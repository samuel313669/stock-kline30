/* All stocks in the navigation scope share the visible chart's close timeline. */
"use strict";
/* A separate subscription: color inputs never follow statistics selection/cursor. */
window.createComparisonIntervalColors = ({ root, request, onChange }) => {
  const preferenceKey = "kline30.comparison-colors.v1";
  let preference = { basis: "marketCap", side: "before", days: 20, metric: "returnPct" };
  try {
    const saved = JSON.parse(window.localStorage.getItem(preferenceKey));
    if (["marketCap", "interval"].includes(saved?.basis)) preference.basis = saved.basis;
    if (["before", "after"].includes(saved?.side)) preference.side = saved.side;
    if (Number.isInteger(saved?.days) && saved.days >= 1 && saved.days <= 3840) preference.days = saved.days;
    if (["returnPct", "amplitude"].includes(saved?.metric)) preference.metric = saved.metric;
  } catch { }
  const find = name => root.querySelector(`[data-comparison-color-${name}]`);
  const cache = new Map();
  let source = { stocks: [] }, entry = null, signature = "", controller = null, generation = 0;
  let syncedBasis = "", syncedDays = null;
  let loading = false, processed = 0, error = "", forceRefresh = false, disposed = false;
  const label = () => `0轴${preference.side === "before" ? "前" : "后"}${preference.days}日${preference.metric === "returnPct" ? "涨跌幅" : "振幅"}`;
  const percent = value => Number.isFinite(value) ? (value > 0 ? "+" : "") + value.toFixed(2) + "%" : "—";
  const range = () => entry?.ranges?.[preference.days]?.[preference.side];
  const rangeText = () => range() ? `${range().start || "历史不足"} — ${range().end || "未来不足"}` : "区间日期待计算";
  const reading = key => entry?.rows.get(key)?.windows?.[preference.days]?.[preference.side];
  function value(key) {
    const result = reading(key)?.[preference.metric];
    return !loading && !error && Number.isFinite(result) ? result : null;
  }
  function description(key) {
    const reason = loading ? `正在加载 ${processed}/${source.stocks.length}项` : error
      || entry?.rows.get(key)?.error || reading(key)?.reasons?.[preference.metric] || "该对象未返回所选指标。";
    return `${label()} · 实际0轴 ${source.anchorDate || "—"} · ${rangeText()} · ${value(key) === null ? reason : percent(value(key))}`;
  }
  function render(repaint = true, notify = true) {
    root.dataset.loading = String(loading); root.dataset.processed = processed;
    for (const name of ["basis", "side", "metric", "days"]) {
      for (const button of root.querySelectorAll(`button[data-comparison-color-${name}]`)) {
        button.setAttribute("aria-pressed", String(button.getAttribute(`data-comparison-color-${name}`) === String(preference[name])));
      }
    }
    find("interval").hidden = preference.basis !== "interval";
    find("context").hidden = preference.basis !== "interval";
    find("error").hidden = preference.basis !== "interval";
    find("context").textContent = `${label()} · 实际0轴 ${source.anchorDate || "—"} · ${rangeText()}`
      + (source.inputDate && source.inputDate !== source.anchorDate ? ` · 输入日期 ${source.inputDate}` : "")
      + (loading ? ` · 正在加载 ${processed}/${source.stocks.length}项，完成后统一排名` : error ? " · " + error : "");
    if (notify) onChange?.(repaint);
  }
  function stop() { ++generation; controller?.abort(); controller = null; loading = false; signature = ""; }
  function sync(next) {
    const previous = source;
    source = next;
    // Cursor painting repeatedly syncs information with the same daily inputs.
    if (signature && syncedBasis === preference.basis && syncedDays === preference.days
        && ["stocks", "active", "stale", "anchorDate", "inputDate", "error", "reference", "adjust", "syntheticBaseline"].every(field => previous[field] === next[field])) return;
    syncedBasis = preference.basis; syncedDays = preference.days;
    const codes = next.stocks.map(stock => stock.key).sort();
    const key = JSON.stringify([next.reference, next.anchorDate, "exact", next.adjust, next.syntheticBaseline, preference.days]);
    const nextSignature = JSON.stringify([preference.basis, next.active, next.stale, next.error, next.inputDate, key, codes]);
    if (disposed || signature === nextSignature) return;
    stop(); signature = nextSignature; entry = null; processed = 0; error = "";
    if (preference.basis !== "interval") { render(); return; }
    if (!next.active || next.stale || next.error || !next.anchorDate || !codes.length) {
      error = next.error || (next.stale ? "等待当前对比范围或行情窗口更新。" : !next.anchorDate ? "当前窗口没有可用的0轴日期。" : "当前没有对比对象。");
      render(); return;
    }
    entry = cache.get(key) || { rows: new Map(), ranges: null, calendar: "" };
    cache.delete(key); cache.set(key, entry);
    while (cache.size > 4) cache.delete(cache.keys().next().value);
    const missing = codes.filter(code => !entry.rows.has(code));
    processed = codes.length - missing.length; loading = Boolean(missing.length);
    const refresh = forceRefresh; forceRefresh = false;
    render();
    if (!missing.length) return;
    const abort = new AbortController(); controller = abort;
    const token = generation, captured = entry, days = preference.days;
    let offset = 0;
    const current = () => !disposed && token === generation && !abort.signal.aborted;
    async function worker() {
      while (current() && offset < missing.length) {
        const batch = missing.slice(offset, offset += 8);
        try {
          const data = await request("/api/stock-comparison/baseline-stats", { method: "POST", signal: abort.signal,
            body: { codes: batch, reference: next.reference, anchorDate: next.anchorDate, anchorMode: "exact", days,
              adjust: next.adjust, baselineDate: next.syntheticBaseline, refresh } });
          if (!current()) return;
          const date = value => value === null || typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
            && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
          if (data?.anchorDate !== next.anchorDate || data.requestedAnchorDate !== next.anchorDate || data.adjust !== next.adjust
              || !data.ranges || Object.keys(data.ranges).length !== 1 || typeof data.calendar !== "string" || !Array.isArray(data.rows)
              || ["before", "after"].some(side => {
                const span = data.ranges[days]?.[side];
                return !span || span.days !== days || !date(span.start) || !date(span.end)
                  || (side === "before" ? span.end : span.start) !== next.anchorDate
                  || span.start && span.end && span.start >= span.end;
              })) throw new Error("区间配色响应的日期或跨度无效。");
          if (captured.ranges && (JSON.stringify(captured.ranges) !== JSON.stringify(data.ranges) || captured.calendar !== data.calendar)) throw new Error("共同交易日区间在加载期间发生变化，请刷新。");
          captured.ranges = data.ranges; captured.calendar = data.calendar;
          const found = new Map(), duplicates = new Set();
          for (const row of data.rows) {
            if (!batch.includes(row?.key)) continue;
            if (found.has(row.key)) duplicates.add(row.key);
            found.set(row.key, row);
          }
          for (const code of batch) {
            const row = found.get(code);
            const invalid = row && ["before", "after"].some(side => {
              const reading = row.windows?.[days]?.[side];
              return !reading || reading.expectedDays !== days || !Number.isInteger(reading.observedDays)
                || reading.observedDays < 0 || reading.observedDays > days
                || ["returnPct", "amplitude"].some(field => reading[field] !== null && !Number.isFinite(reading[field]) || typeof reading.reasons?.[field] !== "string");
            });
            captured.rows.set(code, duplicates.has(code) ? { error: "区间配色响应包含重复对象。" }
              : invalid ? { error: "该对象的区间配色指标响应无效。" } : row || { error: "区间配色数据未返回。" });
          }
        } catch (failure) {
          if (!current()) return;
          for (const code of batch) captured.rows.set(code, { error: failure.message || "区间配色请求失败。" });
        }
        processed += batch.length; render(false);
      }
    }
    Promise.all([worker(), worker()]).then(() => {
      if (!current()) return;
      loading = false; controller = null; render();
    });
  }
  function save() { try { window.localStorage.setItem(preferenceKey, JSON.stringify(preference)); } catch { } }
  function applyDays(value) {
    const text = String(value).trim();
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < 1 || Number(text) > 3840) {
      find("error").textContent = "交易日须为1—3840的整数；已应用值仍为" + preference.days + "日。";
      find("input").setAttribute("aria-invalid", "true"); return;
    }
    find("error").textContent = ""; find("input").removeAttribute("aria-invalid");
    find("input").value = Number(text);
    if (preference.days === Number(text)) return;
    preference.days = Number(text); save(); sync(source);
  }
  root.addEventListener("click", event => {
    for (const name of ["basis", "side", "metric"]) {
      const button = event.target.closest(`button[data-comparison-color-${name}]`);
      if (!button || preference[name] === button.getAttribute(`data-comparison-color-${name}`)) continue;
      preference[name] = button.getAttribute(`data-comparison-color-${name}`); save();
      if (name === "basis") sync(source); else render();
    }
    const quick = event.target.closest("button[data-comparison-color-days]");
    if (quick) applyDays(quick.dataset.comparisonColorDays);
    if (event.target.closest("[data-comparison-color-apply]")) applyDays(find("input").value);
  });
  find("input").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); applyDays(event.target.value); } });
  find("input").value = preference.days;
  // Initialize controls before the chart has its first context, without painting.
  render(false, false);
  return {
    sync, value, description, get basis() { return preference.basis; }, get directional() { return preference.basis === "interval" && preference.metric === "returnPct"; },
    get status() { return `${label()} · 有效 ${source.stocks.filter(stock => value(stock.key) !== null).length}/${source.stocks.length}项 · `
      + (loading ? `正在加载 ${processed}/${source.stocks.length}项 · ` : "") + (error ? error + " · " : "") + "缺失为灰色"; },
    format: percent,
    refresh() { stop(); cache.clear(); entry = null; forceRefresh = true; },
    stop() { stop(); entry = null; },
    dispose() { disposed = true; stop(); cache.clear(); }
  };
};
window.createStockComparison = ({ root, request, getScope, getContext, onHighlight, onAdjustWindow,
  getChartWindow = () => null, onChartWindowChange, getMarkers = () => [], getMarkerShape, getFilterRange = () => null,
  getControls = () => ({}), onPeriodChange, onPresetChange, onRefreshReference, informationRoot, getStockInformation,
  onInformationChange, onEventMarker, baselineStatsStore,
  onOpenMarkers, onOpenInformation, onOpenNavigation, onMarkerToggle, onRankingChange, onImportBasket, getBasketCount = () => 0, sortRoot, initialKey = null,
  initialBaselineDate = "", onBaselineChange, initialPlotHeight = null, onPlotHeightChange, initialSelectionCleared = false,
  initialComparisonStats, onComparisonStatsChange, initialComparisonCurve, onComparisonCurveChange }) => {
  const validCurve = value => value && ["cumulative", "rolling"].includes(value.mode)
    && Number.isInteger(value.lookback) && value.lookback >= 1 && value.lookback <= 3840;
  let comparisonCurve = validCurve(initialComparisonCurve) ? { ...initialComparisonCurve } : { mode: "cumulative", lookback: 20 };
  const roundingPreferenceKey = "kline30.stock-comparison-rounding-window.v1";
  const turningLabels = {
    "rounding-bottom": "圆弧底", "rounding-top": "圆弧顶", "v-bottom": "V形底", "v-top": "倒V形顶",
    "double-bottom": "双底（W底）", "double-top": "双顶（M顶）", "triple-bottom": "三重底", "triple-top": "三重顶",
    "head-shoulders-bottom": "头肩底", "head-shoulders-top": "头肩顶"
  };
  let roundingWindow = 60, roundingPoints = [];
  try {
    const saved = JSON.parse(window.localStorage.getItem(roundingPreferenceKey));
    if (Number.isInteger(saved) && saved >= 20 && saved <= 3840) roundingWindow = saved;
  } catch { /* Use the default when storage is unavailable. */ }
  const rolling = () => comparisonCurve.mode === "rolling";
  const curveUnit = () => ({ day: "日K线", week: "周K线", month: "月K线", cycle: "涨跌段" })[context?.period] || `${context?.period || getControls().period || "30"}分钟K线`;
  const rollingLabel = () => `${comparisonCurve.lookback}根${curveUnit()}涨跌幅`;
  const currentReturnLabel = () => rolling() ? (cursorIndex === null ? "末点" : "光标") + " · " + rollingLabel() : cursorIndex === null ? "窗口涨幅" : "光标涨幅";
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const signed = value => (value > 0 ? "+" : "") + (Math.abs(value) < .005 ? 0 : value).toFixed(2) + "%";
  const marketCaps = new Map(), curveColors = new Map();
  const color = key => {
    if (intervalColors.basis === "interval" || !String(key).startsWith("index-")) return curveColors.get(key) || "#96a0b2";
    let seed = /^\d{6}$/.test(key) ? Number(key) : 0;
    if (!/^\d{6}$/.test(key)) for (const char of String(key)) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
    return `hsl(${seed * 137.508 % 360} 65% 65%)`;
  };
  const kind = stock => String(stock?.key).startsWith("index-") ? stock.category === "自定义" ? "自定义指数" : stock.category === "概念" ? "概念指数" : ["主要指数", "沪市指数", "深市指数", "北证指数"].includes(stock.category) ? "大盘指数" : "行业指数" : "股票";
  const returnRanges = { days6to10: "6—10日", days11to20: "11—20日", recent3: "最近3日", recent6: "最近6日", recent10: "最近10日", recent20: "最近20日" };
  const forwardRanges = { future1: "未来1日", future3: "未来3日", future5: "未来5日", future10: "未来10日", future20: "未来20日" };
  const dailyRanges = { ...returnRanges, ...forwardRanges };
  const drawMetricLabels = { maxAbsPct: "离0轴最大幅度", rangePct: "曲线高低差", returnStdPct: "收益率标准差" };
  const rangeReading = (row, name) => Object.hasOwn(returnRanges, name) ? row?.ranges?.[name] : row?.forwardRanges?.[name];
  root.innerHTML = `<header class="stock-heading comparison-heading"><div class="stock-identity"><div class="stock-name"><h2 data-comparison-name>股票对比</h2><button type="button" class="btn comparison-clear-selection" data-comparison-clear-selection aria-label="取消当前选中股票或指数" title="取消当前选中，返回列表汇总" disabled>× 取消选中</button><span class="stock-code" data-comparison-code></span><span class="stock-list-membership" data-list-membership role="status" hidden></span></div><div class="latest"><strong data-comparison-price>—</strong><span>元</span></div><span class="badge">股票对比</span><span class="comparison-heading-return">窗口涨幅 <b data-comparison-return>—</b></span></div><div class="baseline-span" data-comparison-baseline-span hidden aria-label="0轴前后涨跌"></div><div class="view-switch-mount"></div><div class="stock-heading-actions"><div class="layout-controls-mount"></div><div class="header-utilities-mount"></div></div></header>
    <div class="range-toolbar comparison-range-toolbar" role="group" aria-label="股票对比周期和时间范围"><div class="comparison-period-options" role="group" aria-label="股票对比周期" data-comparison-periods></div><div class="comparison-range-presets" role="group" aria-label="股票对比时间范围" data-comparison-presets></div><label class="comparison-baseline-control">0轴日期 <input type="date" data-comparison-baseline-date aria-label="0轴日期"></label><button type="button" class="btn" data-comparison-baseline-clear>跟随窗口起点</button><button type="button" class="btn" data-comparison-baseline-locate>定位0轴</button><strong class="window-range" data-comparison-dates></strong></div>
  <section class="panel comparison-panel">
    <div class="section-heading comparison-chart-heading"><h3>累计涨跌幅对比</h3><p class="section-note" data-comparison-status role="status" aria-live="polite"></p><div class="comparison-chart-actions"><button type="button" class="btn" data-comparison-list aria-controls="stock-navigation">股票列表</button><button type="button" class="btn" data-comparison-add aria-haspopup="dialog" aria-controls="comparison-add-dialog">添加对比</button><button type="button" class="btn" data-comparison-marker-toggle="indices" aria-pressed="false">指数竖线</button><button type="button" class="btn" data-comparison-marker-toggle="industries" aria-pressed="false">行业竖线</button><button type="button" class="btn" data-comparison-marker-toggle="statistics" aria-pressed="false">统计标记</button><button type="button" class="btn" data-comparison-legend-toggle aria-expanded="true">图例</button><button type="button" class="btn" data-comparison-coverage>覆盖明细</button><button type="button" class="btn" data-comparison-information>图表信息</button><button type="button" class="btn" data-comparison-clear-selection aria-label="取消当前选中股票或指数" disabled>取消选中</button></div></div>
    <div class="comparison-v3-ribbon" data-comparison-v3-ribbon><div class="comparison-v3-ribbon-group"><span class="badge cyan">过滤与篮子联动</span><span class="section-note" data-comparison-v3-filter-summary>过滤条件：未启用</span></div><div class="comparison-v3-ribbon-actions"><button type="button" class="btn" data-comparison-open-filter>设置固定日期过滤</button><button type="button" class="btn" data-comparison-import-basket disabled>+ 导入标的篮子</button></div></div>
    <div class="comparison-color-controls" data-comparison-color-controls>
      <div class="comparison-color-options" role="group" aria-label="配色依据"><span>配色依据</span><button type="button" class="btn" data-comparison-color-basis="marketCap">总市值</button><button type="button" class="btn" data-comparison-color-basis="interval">0轴区间</button></div>
      <label title="按当前可见窗口的指标从小到大绘制，缺失指标先画，选中曲线置顶；不改变列表排名">绘制顺序 <select data-comparison-draw-order aria-label="绘制顺序">${Object.entries(drawMetricLabels).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select><span class="section-note">小 → 大</span></label>
      <div class="comparison-color-interval" data-comparison-color-interval hidden>
        <div class="comparison-color-options" role="group" aria-label="配色区间方向"><button type="button" class="btn" data-comparison-color-side="before">前</button><button type="button" class="btn" data-comparison-color-side="after">后</button></div>
        <div class="comparison-color-options" role="group" aria-label="配色指标"><button type="button" class="btn" data-comparison-color-metric="returnPct">涨跌幅</button><button type="button" class="btn" data-comparison-color-metric="amplitude">振幅</button></div>
        <div class="comparison-color-options" role="group" aria-label="配色交易日跨度">${[5, 10, 15, 20].map(days => `<button type="button" class="btn" data-comparison-color-days="${days}">${days}日</button>`).join("")}</div>
        <div class="comparison-color-options"><label>自定义 <input type="text" inputmode="numeric" data-comparison-color-input aria-label="配色交易日数" aria-describedby="comparison-color-error" maxlength="8"> 日</label><button type="button" class="btn" data-comparison-color-apply>应用</button></div>
      </div>
      <span class="section-note comparison-color-context" data-comparison-color-context hidden></span><span id="comparison-color-error" class="comparison-color-error" data-comparison-color-error role="alert"></span>
    </div>
    <div class="comparison-legend" data-comparison-legend></div>
    <div class="comparison-cap-scale section-note" data-comparison-cap-scale><span data-comparison-color-min>小市值</span><i aria-hidden="true"></i><span data-comparison-color-max>大市值</span><span data-comparison-color-zero hidden>下跌 — 0 — 上涨</span><span data-comparison-cap-status>总市值配色 · 缺失为灰色 · 指数独立配色</span></div>
    <div class="comparison-time-axis-summary" data-comparison-time-axis-summary><span class="comparison-time-axis-summary-label">时间轴<small data-comparison-time-axis-drag>拖动平移</small></span><span class="comparison-time-axis-summary-track" data-comparison-time-axis-summary-track role="slider" tabindex="-1" aria-disabled="true" aria-orientation="horizontal" aria-label="股票对比时间轴，左右拖动或使用左右键平移当前日期窗口"></span></div>
    <p class="stats-padding section-note comparison-filter-location" data-comparison-filter-location hidden><span data-comparison-filter-visibility></span><button class="btn" type="button" data-comparison-filter-locate disabled>定位过滤区间</button></p>
    <div class="comparison-plot"><canvas class="comparison-base" aria-hidden="true"></canvas><svg class="comparison-markers" aria-hidden="true"></svg><canvas class="comparison-focus" tabindex="0" role="img" aria-label="股票累计涨跌幅对比，可按住Ctrl加滚轮或双指缩放、Shift加滚轮横移、左右拖动、双击放大或还原整个图表，左右键查看时间点，Shift加左右键平移，上下键或加减键缩放" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + -"></canvas><svg class="comparison-filter-markers" aria-hidden="true"></svg></div>
    <div class="comparison-height-resize" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="对比图高度" title="上下拖拽调整高度，双击或按 Esc 恢复自动"><span>拖拽调整高度</span></div>
    <p class="stats-padding comparison-highlight" data-comparison-highlight role="status" aria-live="polite">点击左侧股票或图中曲线高亮查看。</p>
    <p class="stats-padding section-note" data-comparison-cursor></p>
    <p class="stats-padding section-note comparison-marker-reading" data-comparison-marker-reading></p>
    <div class="comparison-timeline"><span data-comparison-first-date></span><input type="range" min="0" max="0" step="1" value="0" aria-label="股票对比日期窗口" data-comparison-slider disabled><span data-comparison-last-date></span></div>
    <div class="comparison-navigation"><div class="comparison-window-actions"><button type="button" class="btn" data-comparison-earliest>最早</button><button type="button" class="btn" data-comparison-backward>← 前移</button><button type="button" class="btn" data-comparison-forward>后移 →</button><button type="button" class="btn" data-comparison-latest>最新窗口</button></div><div class="comparison-zoom-actions"><span class="section-note" data-comparison-window></span><button type="button" class="btn" data-comparison-zoom="out" aria-label="缩小股票对比图">－ 缩小</button><button type="button" class="btn" data-comparison-zoom="in" aria-label="放大股票对比图">＋ 放大</button><button type="button" class="btn" data-comparison-reset>全区间</button><button type="button" class="btn" data-comparison-fullscreen>全屏</button></div></div>
    <p class="stats-padding section-note comparison-help-line">下沿拖拽调高度，双击手柄恢复自动 · 双击图形放大 / 还原 · Ctrl＋滚轮 / 双指缩放 · Shift＋滚轮 / 左右拖动平移 · 点击固定读数 · Esc取消固定</p>
    <details class="comparison-method"><summary>对比口径与标记设置</summary><p class="section-note" data-comparison-range></p><p class="section-note" data-comparison-baseline>统一起点收盘价为0%；该时点缺行情的股票不参与，后续缺行情处断线。</p><p class="section-note">纵轴为累计涨跌幅。全部有效股票均绘制；概览保留峰谷并按需采样，高亮曲线加载完整数据。缺失位置不连接。</p><div class="comparison-chart-actions"><button type="button" class="btn" data-comparison-markers>标记设置</button><button type="button" class="btn" data-comparison-adjust>调整行情窗口</button><button type="button" class="btn" data-comparison-refresh>刷新 / 重试</button></div></details>
  </section>
  <section class="panel comparison-detail"><div class="section-heading"><h3>股票与覆盖明细</h3><label>筛选明细 <input type="search" data-comparison-search placeholder="股票名称 / 代码" autocomplete="off"></label></div>
    <p class="stats-padding section-note" data-comparison-recent-range role="status">各区间涨跌幅按共同交易日计算，截止当前窗口末日；点击所在行高亮股票。</p>
    <div class="comparison-bottom-controls" role="group" aria-label="顶底形态判断参数"><label>形态回看 <input type="number" min="20" max="3840" step="1" data-comparison-rounding-window aria-label="顶底形态判断根数" aria-describedby="comparison-rounding-error"> 根当前周期K线</label><button type="button" class="btn" data-comparison-rounding-apply>应用</button><span id="comparison-rounding-error" data-comparison-rounding-error role="alert"></span></div>
    <p class="stats-padding section-note comparison-bottom-context" data-comparison-rounding-context></p>
    <div class="table-scroll" tabindex="0" aria-label="股票对比覆盖明细"><table class="market-table"><thead><tr><th>股票</th>${Object.entries(returnRanges).map(([key, label]) => `<th data-sort-column="${key}" aria-sort="none"><button type="button" class="text-button" data-comparison-sort-column="${key}">${label} ↕</button></th>`).join("")}<th data-sort-column="window" aria-sort="descending"><button type="button" class="text-button" data-comparison-sort-column="window">窗口涨幅 ↓</button></th>${Object.entries(forwardRanges).map(([key, label]) => `<th data-sort-column="${key}" aria-sort="none"><button type="button" class="text-button" data-comparison-sort-column="${key}">${label} ↕</button></th>`).join("")}<th>最新总市值 / 元</th><th data-comparison-rounding-heading>弧形底部</th><th data-comparison-turning-heading>顶底特征</th><th>实际截至</th><th>覆盖 / 参考点</th><th>状态</th></tr></thead><tbody data-comparison-rows></tbody></table></div>
    <div class="comparison-pagination"><button type="button" class="btn" data-comparison-prev>上一页</button><span data-comparison-page></span><button type="button" class="btn" data-comparison-next>下一页</button></div>
  </section>`;
  const elements = new Map();
  const el = name => {
    if (elements.has(name)) return elements.get(name);
    const element = root.querySelector(`[data-comparison-${name}]`);
    if (element) elements.set(name, element);
    return element;
  };
  el("rounding-window").value = roundingWindow;
  const curveControls = document.createElement("div");
  curveControls.className = "comparison-curve-controls comparison-color-controls";
  curveControls.innerHTML = `<div class="comparison-color-options" role="group" aria-label="对比曲线模式"><button type="button" class="btn" data-comparison-curve-mode="cumulative">累计涨跌幅</button><button type="button" class="btn" data-comparison-curve-mode="rolling">相对上涨</button></div>
    <div class="comparison-color-options" data-comparison-lookback-controls><span>往前</span>${[5, 10, 20, 60].map(count => `<button type="button" class="btn" data-comparison-lookback="${count}">${count}</button>`).join("")}<label><input type="text" inputmode="numeric" maxlength="8" data-comparison-lookback-input aria-label="相对上涨跨度" aria-describedby="comparison-lookback-error"> <span data-comparison-lookback-unit></span></label><button type="button" class="btn" data-comparison-lookback-apply>应用</button></div>
    <span class="section-note" data-comparison-curve-context></span><span id="comparison-lookback-error" class="comparison-color-error" data-comparison-lookback-error role="alert"></span>`;
  root.querySelector(".comparison-chart-heading").after(curveControls);
  const headingLabel = document.createElement("span");
  let informationLabelKey = "";
  root.querySelector(".comparison-heading-return").firstChild.replaceWith(headingLabel);
  const ownerDocument = root.ownerDocument;
  const baseCanvas = root.querySelector(".comparison-base"), focusCanvas = root.querySelector(".comparison-focus");
  const timeAxisSummary = root.querySelector("[data-comparison-time-axis-summary]");
  const timeAxisSummaryTrack = root.querySelector("[data-comparison-time-axis-summary-track]");
  const timeAxis = document.createElement("div");
  timeAxis.className = "comparison-time-axis";
  timeAxis.dataset.comparisonTimeAxis = "";
  timeAxis.setAttribute("aria-hidden", "true");
  baseCanvas.parentElement.append(timeAxis);
  const loadingIndicator = window.ComparisonStats.createLoadingIndicator(baseCanvas.parentElement, "对比图");
  const markerSvg = root.querySelector(".comparison-markers");
  const filterSvg = root.querySelector(".comparison-filter-markers");
  const information = document.createElement("div"); information.className = "chart-information-content comparison-information";
  information.innerHTML = '<h3 data-comparison-info-title>股票对比</h3><p class="section-note" data-comparison-info-status role="status"></p><dl>'
    + [["period", "行情周期"], ["window", "当前窗口"], ["baseline", "统一起点"], ["at", "行情时间"], ["value", "累计涨跌幅"], ["ohlc", "开高低收 / 元"], ["change", "本根涨跌幅"], ["volume", "成交量 / 股"], ["amount", "成交额 / 元"], ["market-cap", "最新本地总市值"], ["coverage", "行情覆盖"], ["scope", "对比范围"]]
      .map(([key, label]) => `<dt>${label}</dt><dd data-comparison-info-${key}>—</dd>`).join("")
    + '</dl><p class="section-note" data-comparison-info-markers></p><p class="section-note">悬停查看，点击图形或使用左右键固定所选股票的时间点；Esc取消固定。数据缺失处不补值。</p>';
  const info = name => information.querySelector(`[data-comparison-info-${name}]`);
  const statsReadout = document.createElement("section"); information.prepend(statsReadout);
  const baselineStatsRoot = document.createElement("section"); baselineStatsRoot.className = "comparison-baseline-stats"; baselineStatsRoot.hidden = true;
  information.querySelector("dl").before(baselineStatsRoot);
  const baselineStatistics = window.createComparisonBaselineStats({ root: baselineStatsRoot, request, escapeHTML: esc, store: baselineStatsStore, topRoot: el("baseline-span") });
  const memberCoverage = document.createElement("details"); memberCoverage.className = "industry-index-coverage"; memberCoverage.hidden = true; information.append(memberCoverage);
  let active = false, generation = 0, signature = "", context = null, scope = [], scopeLabel = "";
  let controller = null, focusController = null, timer = null, paintTimer = null, baseFrame = null, focusFrame = null;
  let paintVersion = 0, baseDrawing = false, baseDirty = false, processed = 0, pending = false, page = 0;
  let selectionCleared = initialSelectionCleared === true;
  let highlighted = selectionCleared ? null : initialKey, exact = null, exactKey = null, focusPending = null, focusError = "", cursorIndex = null;
  let geometry = null, extent = [0, 0];
  let drag = null, timeAxisDrag = null, suppressClick = false, markers = [], markerFrame = null;
  let zoom = null, zoomTimer = null, touchBlocked = false;
  let controlsKey = "", stale = false, cursorPinned = false, informationController = null, informationData = null, informationKey = null, informationPending = null, informationError = "", informationRefresh = false, baselineRefresh = false;
  const refreshedInfoKeys = new Set();
  let queuedSignature = null, refreshGeneration = 0;
  const markerDetails = new Map();
  const curves = new Map(), issues = new Map();
  const infoCache = new Map(), recent = new Map(), recentCache = new Map();
  let rankingTimer = null, recentController = null, recentSignature = "", recentGeneration = 0, recentProcessed = 0, recentPending = false, recentRange = "";
  let recentRanges = null, recentForwardRanges = null, recentCalendar = "", recentEndDate = null;
  const detailRows = new Map(), detailIssues = new Map(), detailCache = new Map(), detailReadings = new Map();
  let detailIndex = null, detailController = null, detailTimer = null, detailGeneration = 0, detailPending = false;
  let scopeUnitValue = "只", scopeKindLabel = "股票对比", filtering = false;
  const scopeUnit = () => scopeUnitValue;
  const statsToggle = document.createElement("button"); statsToggle.type = "button"; statsToggle.className = "btn";
  statsToggle.textContent = "统计副图"; statsToggle.dataset.comparisonStatsToggle = "";
  root.querySelector(".comparison-chart-actions").append(statsToggle);
  const statsRoot = document.createElement("section"); root.querySelector(".comparison-height-resize").after(statsRoot);
  function forwardStatsEvent(event) {
    const target = focusCanvas.getBoundingClientRect(), bounds = event.currentTarget.getBoundingClientRect();
    const options = { clientX: target.left + (event.clientX - bounds.left) / bounds.width * target.width,
      clientY: target.top + target.height / 2, deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
      key: event.key, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
      button: event.button, cancelable: true };
    const EventType = event.type === "keydown" ? KeyboardEvent : event.type === "wheel" ? WheelEvent : MouseEvent;
    if (!focusCanvas.dispatchEvent(new EventType(event.type, options))) event.preventDefault();
    event.stopPropagation();
  }
  let statisticsInformationQueued = false;
  function openStatisticsInformation() {
    if (statisticsInformationQueued) return;
    statisticsInformationQueued = true;
    queueMicrotask(() => {
      statisticsInformationQueued = false;
      if (!active) return;
      syncInformation();
      information.scrollTop = 0;
      if (ownerDocument.fullscreenElement === root.querySelector(".comparison-panel")) {
        if (ownerDocument.defaultView.getComputedStyle(information).position === "static") information.scrollIntoView({ block: "nearest" });
      } else {
        onOpenInformation?.({ focus: false });
        const sidebar = informationRoot?.closest(".workspace-tools");
        if (sidebar) sidebar.scrollTop = 0;
      }
    });
  }
  const comparisonStatistics = window.ComparisonStats.create({ root: statsRoot, toggle: statsToggle, request,
    initial: initialComparisonStats, onChange: onComparisonStatsChange,
    isPriceRefreshPending: () => pending || recentPending || Boolean(focusPending || informationPending),
    readoutRoot: statsReadout, onOpenInformation: openStatisticsInformation,
    onCursor(index, pinned) { if (!active || stale || filtering) return; cursorIndex = index; cursorPinned = pinned; paintFocus(); },
    onKey: forwardStatsEvent, onWheel: forwardStatsEvent, onPointer: forwardStatsEvent,
    onPan(fraction) { const range = getChartWindow(); if (range) changeWindow(range.startIndex - Math.round(fraction * range.count), range.count); }
  });
  function syncComparisonStatistics(refresh = false, waiting = false) {
    comparisonStatistics.sync({ active, stale: waiting || pending || stale || filtering || Boolean(!rolling() && baselineDate && !anchorAt),
      context, stocks: scope, baselineAt: anchorAt || context?.timeline?.[0] }, refresh);
  }
  const intervalColors = window.createComparisonIntervalColors({ root: el("color-controls"), request, onChange(repaint) {
    rebuildColors();
    if (repaint) { renderRows(); highlightedText(); scheduleBase(); paintFocus(); }
  } });
  function syncScopeMetadata() {
    const kinds = new Set(scope.map(kind));
    scopeUnitValue = [...kinds].some(value => value !== "股票") ? "项" : "只";
    scopeKindLabel = kinds.size > 1 ? "混合对比" : kinds.size ? [...kinds][0] + "对比" : "股票对比";
  }
  const capValue = key => {
    const value = marketCaps.get(key)?.totalMarketCap;
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const capText = key => capValue(key) === null ? "—" : (capValue(key) / 1e8).toFixed(2) + "亿";
  function capDescription(stock) {
    if (!stock) return "—";
    if (kind(stock) !== "股票") return "指数独立配色";
    const row = marketCaps.get(stock.key);
    return capValue(stock.key) === null ? row?.reason || (pending ? "市值数据正在加载" : "市值数据缺失")
      : `${capText(stock.key)}元 · 不复权收盘 ${row.priceDate || "—"} · 股本更新 ${row.sharesDate || "—"}`;
  }
  function readMarketCaps(data, keys) {
    const expected = new Set(keys), found = new Map(), duplicates = new Set();
    for (const row of Array.isArray(data.marketCaps) ? data.marketCaps : []) {
      if (!row || !expected.has(row.key)) continue;
      if (found.has(row.key)) duplicates.add(row.key);
      found.set(row.key, row);
    }
    for (const key of keys) {
      const row = found.get(key), value = row?.totalMarketCap;
      marketCaps.set(key, duplicates.has(key) ? { totalMarketCap: null, reason: "市值响应包含重复对象" }
        : Number.isFinite(value) && value > 0 ? row : { totalMarketCap: null, reason: row?.reason || "市值数据未返回，请重启服务后刷新。" });
    }
  }
  function rebuildColors() {
    curveColors.clear();
    el("cap-scale").dataset.directional = String(intervalColors.directional);
    el("color-zero").hidden = !intervalColors.directional;
    if (intervalColors.basis === "interval") {
      const rows = scope.filter(stock => intervalColors.value(stock.key) !== null);
      const values = [...new Set(rows.map(stock => intervalColors.value(stock.key)))].sort((a, b) => a - b);
      const palette = new Map(values.map((value, i) => [value, `hsl(${((values.length === 1 ? .5 : i / (values.length - 1)) * 140).toFixed(2)} 85% 60%)`]));
      if (intervalColors.directional) {
        palette.clear(); palette.set(0, "#FFFFFF");
        // Rank distinct magnitudes so ties share colors and close values stay distinct.
        for (const [sign, anchors] of [[1, ["#FACC15", "#FB923C", "#FF4D4F"]], [-1, ["#60A5FA", "#22D3EE", "#22C55E"]]]) {
          const side = values.filter(value => value * sign > 0).sort((a, b) => Math.abs(a) - Math.abs(b));
          side.forEach((value, i) => {
            const position = side.length === 1 ? 2 : i / (side.length - 1) * 2;
            const segment = Math.min(1, Math.floor(position)), weight = position - segment;
            const channels = [1, 3, 5].map(offset => {
              const a = parseInt(anchors[segment].slice(offset, offset + 2), 16);
              const b = parseInt(anchors[segment + 1].slice(offset, offset + 2), 16);
              return Math.round(a + (b - a) * weight).toString(16).padStart(2, "0");
            });
            palette.set(value, "#" + channels.join(""));
          });
        }
      }
      for (const stock of rows) curveColors.set(stock.key, palette.get(intervalColors.value(stock.key)));
      el("color-min").textContent = intervalColors.format(values[0]); el("color-max").textContent = intervalColors.format(values.at(-1));
      if (intervalColors.directional) {
        el("color-min").textContent = values[0] < 0 ? intervalColors.format(values[0]) : "无下跌数据";
        el("color-max").textContent = values.at(-1) > 0 ? intervalColors.format(values.at(-1)) : "无上涨数据";
      }
      el("cap-status").textContent = intervalColors.status;
      return;
    }
    el("color-min").textContent = "小市值"; el("color-max").textContent = "大市值";
    const rows = scope.filter(stock => kind(stock) === "股票" && capValue(stock.key) !== null)
      .sort((a, b) => capValue(a.key) - capValue(b.key));
    const values = [...new Set(rows.map(stock => capValue(stock.key)))];
    const palette = new Map(values.map((value, i) => [value, `hsl(${((values.length === 1 ? .5 : i / (values.length - 1)) * 140).toFixed(2)} 85% 60%)`]));
    for (const stock of rows) curveColors.set(stock.key, palette.get(capValue(stock.key)));
    const count = scope.filter(stock => kind(stock) === "股票").length;
    el("cap-status").textContent = `本地最新总市值 · 有效 ${rows.length}/${count}只 · `
      + (pending ? "正在加载 · " : "") + "缺失为灰色 · 指数独立配色";
  }
  const colorDescription = stock => intervalColors.basis === "interval" ? intervalColors.description(stock.key) : capDescription(stock);
  const drawOrderPreferenceKey = "kline30.stock-comparison-draw-order.v1";
  let drawMetric = "maxAbsPct";
  try {
    const saved = JSON.parse(localStorage.getItem(drawOrderPreferenceKey));
    if (Object.hasOwn(drawMetricLabels, saved)) drawMetric = saved;
  } catch { /* Keep the default drawing order when storage is unavailable. */ }
  el("draw-order").value = drawMetric;
  el("draw-order").addEventListener("change", () => {
    const next = el("draw-order").value;
    if (!Object.hasOwn(drawMetricLabels, next) || next === drawMetric) return;
    drawMetric = next;
    try { localStorage.setItem(drawOrderPreferenceKey, JSON.stringify(drawMetric)); } catch { /* Drawing remains usable without persistence. */ }
    invalidateBase(); scheduleBase();
  });
  let sort = { mode: "window", order: "desc", days: 20 };
  try {
    const saved = JSON.parse(localStorage.getItem("kline30.stock-comparison-sort.v1"));
    if ((["window", "recent"].includes(saved?.mode) || saved?.mode === "range" && Object.hasOwn(dailyRanges, saved.range))
      && ["asc", "desc"].includes(saved.order) && Number.isInteger(saved.days) && saved.days >= 1 && saved.days <= 3840) sort = saved;
  } catch { /* Keep usable sorting defaults when storage is unavailable. */ }
  const calendarDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
  let baselineDate = calendarDate(initialBaselineDate) ? initialBaselineDate : "";
  let anchorAt = null;
  const minPlotHeight = 300, maxPlotHeight = 1400;
  let plotHeight = Number.isInteger(initialPlotHeight) && initialPlotHeight >= minPlotHeight && initialPlotHeight <= maxPlotHeight ? initialPlotHeight : null;
  let heightDrag = null;
  function resolveBaseline(value = context) { return window.resolveBaselineStatisticsAnchor(value, baselineDate); }
  function baselineWindow() {
    if (!baselineDate || !context) return null;
    const dates = context.dates || [...new Set((context.fullTimeline || context.timeline || []).map(at => context.period === "cycle" ? at : at.slice(0, 10)))];
    const index = dates.findIndex(day => {
      const end = String(day).slice(0, 10);
      const start = context.cycles?.[day]?.labelStart?.slice(0, 10) || context.periodStarts?.[end] || end;
      return start <= baselineDate && baselineDate <= end;
    });
    if (index < 0) return null;
    const range = getChartWindow();
    const count = range?.count || Math.max(1, dates.length);
    const total = range?.total || dates.length;
    let start = range?.startIndex || 0;
    if (index < start) start = index;
    else if (index >= start + count) start = index - count + 1;
    return { start: Math.max(0, Math.min(Math.max(0, total - count), start)), count };
  }
  function baselineText(value = context) {
    const resolved = resolveBaseline(value);
    if (rolling()) return `相对上涨 =（当前收盘价 ÷ 往前${comparisonCurve.lookback}根${curveUnit()}收盘价 − 1）× 100%；固定0轴日期仅供区间统计和配色使用。`
      + (baselineDate ? ` 输入日期 ${baselineDate}${resolved.at ? "，实际收盘 " + resolved.at : " 未在已加载行情内解析，不影响相对曲线"}。` : "");
    if (baselineDate && !resolved.at) return `${baselineDate} 不在当前已加载行情内，未按窗口起点代替。`;
    const at = resolved.at || value?.timeline?.[0];
    if (!at) return "统一起点收盘价为0%；该时点缺行情的股票不参与，后续缺行情处断线。";
    const outside = resolved.at && value.timeline?.indexOf(resolved.at) < 0 ? "当前窗口外，" : "";
    return `${resolved.at ? "0轴" : "统一起点"} ${at} 的收盘价为0%；${outside}该时点缺行情的股票不参与，后续缺行情处断线。`;
  }
  function windowSpan(start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (Math.abs(start) < 1e-12) return end;
    const value = ((end / 100 + 1) / (start / 100 + 1) - 1) * 100;
    return Number.isFinite(value) ? value : null;
  }
  function windowReturn(key) {
    const curve = curves.get(key);
    if (stale || !curve || !context?.timeline?.length) return null;
    if (rolling()) return detailReading(key)?.value ?? null;
    const start = pointValue(curve, 0);
    if (cursorIndex !== null) return windowSpan(start, detailReading(key)?.value);
    return windowSpan(start, curve.lastAt === context.timeline.at(-1) ? curve.lastPct : null);
  }
  function detailReading(key) {
    const curve = curves.get(key);
    if (stale || !curve) return null;
    if (cursorIndex === null || cursorIndex === context.timeline.length - 1) return { value: curve.lastAt === context.timeline.at(-1) ? curve.lastPct : null, lastAt: curve.lastAt, count: curve.count, missing: curve.missing };
    if (detailReadings.has(key)) return detailReadings.get(key);
    if (curve.sampled) {
      const row = detailRows.get(key);
      return row ? { value: row.lastAt === context.timeline[cursorIndex] ? row.lastPct : null, lastAt: row.lastAt, count: row.count, missing: row.missing } : null;
    }
    let count = 0, last = null;
    for (const segment of curve.segments) {
      let low = 0, high = segment.length / 2;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (segment[middle * 2] <= cursorIndex) low = middle + 1; else high = middle;
      }
      count += low;
      if (low) last = segment[(low - 1) * 2];
    }
    const reading = { value: pointValue(curve, cursorIndex), lastAt: last === null ? null : context.timeline[last], count, missing: cursorIndex + 1 - count };
    detailReadings.set(key, reading); return reading;
  }
  const detailCutoff = () => cursorIndex !== null ? context?.timeline?.[cursorIndex]?.slice(0, 10) : getChartWindow()?.end?.slice(0, 10) || getContext()?.timeline?.at(-1)?.slice(0, 10);
  const detailReason = key => issues.get(key) || detailIssues.get(key) || (cursorIndex !== null && curves.get(key)?.sampled && !detailReading(key) ? "光标时点数据正在加载" : cursorIndex !== null ? "光标时点缺少行情" : "缺少窗口末点行情");
  function clearDetails() {
    detailController?.abort(); detailController = null; ++detailGeneration;
    clearTimeout(detailTimer); detailTimer = null; detailIndex = null; detailPending = false;
    detailRows.clear(); detailIssues.clear(); detailCache.clear(); detailReadings.clear();
  }
  function syncDetails() {
    if (!active || stale || cursorIndex === detailIndex) return;
    detailIndex = cursorIndex;
    detailController?.abort(); detailController = null; ++detailGeneration;
    clearTimeout(detailTimer); detailTimer = null;
    detailRows.clear(); detailIssues.clear(); detailReadings.clear(); detailPending = false;
    const index = cursorIndex, keys = index === null || index === context.timeline.length - 1 ? [] : scope.filter(stock => curves.get(stock.key)?.sampled).map(stock => stock.key);
    const cacheKey = JSON.stringify([index, anchorAt, comparisonCurve, rolling() ? context.calculationTimeline : null, keys]), cached = detailCache.get(cacheKey);
    if (cached) {
      for (const [key, row] of cached.rows) detailRows.set(key, row);
      for (const [key, reason] of cached.issues) detailIssues.set(key, reason);
    } else detailPending = Boolean(keys.length);
    if (recentEndDate !== detailCutoff()) clearRecent();
    syncSort(); scheduleRanking();
    detailTimer = setTimeout(() => {
      detailTimer = null;
      if (!active || stale || index !== cursorIndex) return;
      loadRecent();
      if (keys.length && !cached) loadDetailSnapshot(index, keys, cacheKey);
    }, 180);
  }
  async function loadDetailSnapshot(index, keys, cacheKey) {
    const token = detailGeneration, captured = context, timeline = captured.timeline.slice(0, index + 1);
    const abort = new AbortController(); detailController = abort;
    let offset = 0, failed = false;
    async function worker() {
      while (active && token === detailGeneration && offset < keys.length) {
        const codes = keys.slice(offset, offset += 8);
        try {
          const data = readResult(await request("/api/stock-comparison/query", { method: "POST", signal: abort.signal,
            body: withAnchor({ codes, period: captured.period, adjust: captured.adjust, baselineDate: captured.baselineDate, cycleContext: captured.cycleContext, timeline, maxPoints: 8 }) }), codes, timeline.length, timeline, anchorAt);
          if (!active || token !== detailGeneration || abort.signal.aborted) return;
          for (const row of data.series) detailRows.set(row.key, row);
          for (const row of data.issues) detailIssues.set(row.key, row.reason);
        } catch (error) {
          if (token !== detailGeneration || abort.signal.aborted) return;
          failed = true;
          for (const key of codes) detailIssues.set(key, error.message);
        }
        scheduleRanking();
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    await Promise.all([worker(), worker()]);
    if (active && token === detailGeneration) {
      detailPending = false;
      if (!failed) {
        detailCache.set(cacheKey, { rows: new Map(detailRows), issues: new Map(detailIssues) });
        while (detailCache.size > 8) detailCache.delete(detailCache.keys().next().value);
      }
      scheduleRanking();
      if (rolling()) syncInformation();
    }
  }
  function getRanking(key) {
    const row = recent.get(key);
    if (sort.mode === "range") return { value: rangeReading(row, sort.range)?.returnPct ?? null, reason: rangeReading(row, sort.range)?.reason ?? "交易日区间数据正在加载" };
    return sort.mode === "recent" ? { value: row?.returnPct ?? null, reason: row?.reason ?? "最近交易日数据正在加载" }
      : { value: windowReturn(key), reason: stale ? "窗口正在更新" : windowReturn(key) === null ? detailReason(key) : "" };
  }
  function sortStocks(stocks) {
    return [...stocks].sort((a, b) => {
      const av = getRanking(a.key).value, bv = getRanking(b.key).value;
      if (Number.isFinite(av) !== Number.isFinite(bv)) return Number.isFinite(av) ? -1 : 1;
      return Number.isFinite(av) && av !== bv ? (sort.order === "asc" ? av - bv : bv - av) : a.code.localeCompare(b.code);
    });
  }
  function getSortLabel() { return (sort.mode === "window" ? currentReturnLabel() : sort.mode === "range" ? dailyRanges[sort.range] : `最近${sort.days}日`) + (sort.order === "asc" ? " ↑" : " ↓"); }
  const activeRange = () => sort.mode === "range" ? sort.range : sort.mode === "recent" && Object.hasOwn(returnRanges, "recent" + sort.days) ? "recent" + sort.days : null;
  function syncSort() {
    const windowSort = sortRoot?.querySelector('[data-sort-mode="window"]');
    if (windowSort) windowSort.textContent = rolling() ? currentReturnLabel() : "窗口涨跌幅";
    for (const button of sortRoot?.querySelectorAll("[data-sort-mode]") || []) button.setAttribute("aria-pressed", String(button.dataset.sortMode === sort.mode));
    for (const button of sortRoot?.querySelectorAll("[data-sort-order]") || []) button.setAttribute("aria-pressed", String(button.dataset.sortOrder === sort.order));
    for (const button of sortRoot?.querySelectorAll("[data-sort-range]") || []) button.setAttribute("aria-pressed", String(button.dataset.sortRange === activeRange()));
    const input = sortRoot?.querySelector("input"); if (input && document.activeElement !== input) input.value = sort.days;
    const status = sortRoot?.querySelector("[data-sort-status]");
    if (status) status.textContent = `当前列表 · 全部${getScope().stocks.length}${scopeUnit()} · ${getSortLabel()}` + (recentPending ? ` · 区间统计 ${recentProcessed}/${getScope().stocks.length}` : sort.mode !== "window" && recentRange ? ` · ${recentRange}` : "");
    for (const button of root.querySelectorAll("[data-comparison-sort-column]")) {
      const mode = button.dataset.comparisonSortColumn, selected = mode === "window" ? sort.mode === "window" : mode === activeRange();
      button.textContent = (dailyRanges[mode] || currentReturnLabel()) + (selected ? sort.order === "asc" ? " ↑" : " ↓" : " ↕");
      button.parentElement.setAttribute("aria-sort", selected ? sort.order === "asc" ? "ascending" : "descending" : "none");
    }
    const cutoff = detailCutoff();
    const actualEnd = recentRanges?.recent3?.end;
    el("recent-range").textContent = "各区间累计涨跌幅 · 共同交易日 · " + (cursorIndex === null ? "截止窗口末日 " : "截止光标日期 ") + (cutoff || "—")
      + (actualEnd ? " · 已收盘日 " + actualEnd + " · 日历：" + recentCalendar : "")
      + (rolling() ? ` · 相对曲线列为${rollingLabel()}，覆盖按有效端点计数` : "")
      + (cursorIndex !== null ? " · 曲线读数与覆盖截至 " + context.timeline[cursorIndex] : "")
      + " · 未来各列为基准收盘至后续交易日的累计涨幅，缺数据留空"
      + (recentPending || detailPending ? " · 正在加载…" : "") + " · 点击所在行高亮对比对象。";
  }
  function renderLegend() {
    const chosen = scope.find(stock => stock.key === highlighted);
    const rows = [chosen, ...sortStocks(scope).filter(stock => stock.key !== highlighted)].filter(Boolean).slice(0, 5);
    el("legend").innerHTML = rows.map(stock => `<button type="button" class="text-button" data-comparison-key="${stock.key}" aria-pressed="${stock.key === highlighted}"><i class="comparison-color" title="${esc(colorDescription(stock))}" style="background:${color(stock.key)}"></i>${esc(stock.name)} <span class="${windowReturn(stock.key) > 0 ? "up" : windowReturn(stock.key) < 0 ? "down" : "flat"}">${windowReturn(stock.key) === null ? "—" : signed(windowReturn(stock.key))}</span></button>`).join("") + (scope.length > rows.length ? `<span class="section-note">其余${scope.length - rows.length}${scopeUnit()}</span>` : "");
  }
  function scheduleRanking() {
    if (rankingTimer !== null) return;
    rankingTimer = setTimeout(() => { rankingTimer = null; if (!active) return; syncSort(); renderRows(); renderLegend(); onRankingChange?.(); }, 120);
  }
  function changeSort(next) {
    sort = { ...sort, ...next }; page = 0;
    try { localStorage.setItem("kline30.stock-comparison-sort.v1", JSON.stringify(sort)); } catch { /* Sorting stays usable without persistence. */ }
    syncSort(); renderRows(); renderLegend(); onRankingChange?.(); loadRecent();
  }
  async function loadRecent(refresh = false) {
    if (!active) return;
    const stocks = getScope().stocks, next = getContext(), range = getChartWindow();
    const reference = range?.stockKey || next?.stockKey, adjust = next?.adjust || getControls().adjust;
    const endDate = detailCutoff();
    if (!next?.timeline?.length || !reference || !adjust || !endDate) { clearRecent(); return; }
    const signature = JSON.stringify([reference, adjust, next.baselineDate, endDate, sort.days, stocks.map(stock => stock.key).sort()]);
    if (!refresh && signature === recentSignature) return;
    recentEndDate = endDate;
    if (refresh) recentCache.clear();
    const cached = !refresh && recentCache.get(signature);
    if (cached) {
      clearRecent(); recentSignature = signature; recentEndDate = endDate;
      for (const [key, row] of cached.rows) recent.set(key, row);
      recentRanges = cached.ranges; recentForwardRanges = cached.forwardRanges; recentCalendar = cached.calendar; recentRange = cached.range; recentProcessed = stocks.length;
      scheduleRanking(); return;
    }
    recentController?.abort(); const abort = new AbortController(); recentController = abort;
    const token = ++recentGeneration, days = sort.days;
    recentSignature = signature; recent.clear(); recentProcessed = 0; recentPending = Boolean(stocks.length); recentRange = ""; recentRanges = recentForwardRanges = null; recentCalendar = ""; scheduleRanking();
    let offset = 0, dates = null, failed = false;
    async function worker() {
      while (active && token === recentGeneration && offset < stocks.length) {
        const codes = stocks.slice(offset, offset += 8).map(stock => stock.key);
        try {
          const data = await request("/api/stock-comparison/recent", { method: "POST", signal: abort.signal, body: { codes, reference, days, adjust, baselineDate: next.baselineDate, refresh, endDate, includeRanges: true, includeFuture: true } });
          if (!active || token !== recentGeneration || abort.signal.aborted) return;
          const validDate = value => value === null || typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
          const validReading = row => row && (row.returnPct === null || Number.isFinite(row.returnPct)) && typeof row.reason === "string";
          const validSpan = span => span && validDate(span.start) && validDate(span.end) && (!span.start || !span.end || span.start <= span.end) && (!span.end || span.end <= endDate);
          const validForwardSpan = (span, key) => span && validDate(span.start) && validDate(span.end) && span.days === Number(key.slice(6))
            && (!span.start || span.start <= endDate) && (!span.end || span.start && span.end > span.start);
          if (data.days !== days || data.adjust !== adjust || !validDate(data.start) || !validDate(data.end) || data.end && data.end > endDate
              || typeof data.calendar !== "string" || Object.keys(returnRanges).some(key => !validSpan(data.ranges?.[key]))
              || Object.keys(forwardRanges).some(key => !validForwardSpan(data.forwardRanges?.[key], key))
              || !Array.isArray(data.rows) || data.rows.length !== codes.length || new Set(data.rows.map(row => row.key)).size !== codes.length
              || data.rows.some(row => !codes.includes(row.key) || !validReading(row) || Object.keys(dailyRanges).some(key => !validReading(rangeReading(row, key))))) throw new Error("最近及未来交易日涨跌幅响应无效。");
          const rangeKey = JSON.stringify([data.start, data.end, data.calendar, data.ranges, data.forwardRanges]);
          if (dates !== null && dates !== rangeKey) throw new Error("日线日期范围已变化，请刷新排序。");
          dates = rangeKey;
          for (const row of data.rows) recent.set(row.key, row);
          recentRange = data.end ? `截至 ${data.end}` : "";
          recentRanges = data.ranges; recentForwardRanges = data.forwardRanges; recentCalendar = data.calendar;
        } catch (error) {
          if (token !== recentGeneration || abort.signal.aborted) return;
          failed = true;
          for (const key of codes) recent.set(key, { returnPct: null, reason: error.message,
            ranges: Object.fromEntries(Object.keys(returnRanges).map(name => [name, { returnPct: null, reason: error.message }])),
            forwardRanges: Object.fromEntries(Object.keys(forwardRanges).map(name => [name, { returnPct: null, reason: error.message }])) });
        }
        recentProcessed += codes.length; scheduleRanking();
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    await Promise.all([worker(), worker()]);
    if (token === recentGeneration) {
      recentPending = false;
      if (!failed) {
        recentCache.set(signature, { rows: new Map(recent), ranges: recentRanges, forwardRanges: recentForwardRanges, calendar: recentCalendar, range: recentRange });
        while (recentCache.size > 8) recentCache.delete(recentCache.keys().next().value);
      }
      scheduleRanking();
    }
  }
  function clearRecent() {
    recentController?.abort(); ++recentGeneration; recentSignature = "";
    recent.clear(); recentPending = false; recentProcessed = 0; recentRanges = recentForwardRanges = null; recentRange = ""; recentCalendar = ""; recentEndDate = null;
    scheduleRanking();
  }
  sortRoot?.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button?.dataset.sortMode) changeSort({ mode: button.dataset.sortMode });
    if (button?.dataset.sortOrder) changeSort({ order: button.dataset.sortOrder });
    if (button?.dataset.sortRange) changeSort({ mode: "range", range: button.dataset.sortRange });
  });
  sortRoot?.querySelector("input")?.addEventListener("change", event => {
    const days = Number(event.target.value);
    if (!Number.isInteger(days) || days < 1 || days > 3840) { event.target.setCustomValidity("请输入1—3840的整数交易日数量。"); event.target.reportValidity(); return; }
    event.target.setCustomValidity(""); changeSort({ days, mode: "recent" });
  });
  sortRoot?.querySelector("input")?.addEventListener("input", event => event.target.setCustomValidity(""));
  root.querySelectorAll("[data-comparison-sort-column]").forEach(button => button.addEventListener("click", () => {
    const range = button.dataset.comparisonSortColumn, selected = range === "window" ? sort.mode === "window" : range === activeRange();
    changeSort({ mode: range === "window" ? "window" : "range", range, order: selected && sort.order === "desc" ? "asc" : "desc" });
  }));
  function contextKey(value, stocks) {
    const resolved = resolveBaseline(value);
    return JSON.stringify([value?.stockKey, value?.period, value?.adjust, value?.baselineDate, value?.cycleContext, value?.timeline, baselineDate, resolved.at, comparisonCurve, rolling() ? value?.calculationTimeline : null, roundingWindow, roundingTimeline(value), stocks.map(stock => stock.key).sort()]);
  }
  function roundingTimeline(value) {
    const end = value?.timeline?.at(-1);
    return (value?.calculationTimeline || value?.fullTimeline || value?.timeline || []).filter(at => at <= end).slice(-roundingWindow);
  }
  function withAnchor(body) {
    const next = { ...body, curveMode: comparisonCurve.mode, lookback: comparisonCurve.lookback,
      ...(body.includeMarketCaps ? { roundingWindow, roundingTimeline: roundingPoints } : {}) };
    if (rolling()) {
      const all = context?.calculationTimeline || context?.fullTimeline || context?.timeline || [];
      const first = all.indexOf(body.timeline[0]), last = all.indexOf(body.timeline.at(-1));
      return { ...next, calculationTimeline: first < 0 || last < 0 ? [] : all.slice(Math.max(0, first - comparisonCurve.lookback), last + 1) };
    }
    return anchorAt ? { ...next, baselineAt: anchorAt } : next;
  }
  function syncCurveControls() {
    root.dataset.curveMode = comparisonCurve.mode;
    root.dataset.lookback = comparisonCurve.lookback;
    for (const button of curveControls.querySelectorAll("[data-comparison-curve-mode]")) button.setAttribute("aria-pressed", String(button.dataset.comparisonCurveMode === comparisonCurve.mode));
    for (const button of curveControls.querySelectorAll("[data-comparison-lookback]")) button.setAttribute("aria-pressed", String(Number(button.dataset.comparisonLookback) === comparisonCurve.lookback));
    el("lookback-controls").hidden = !rolling();
    if (ownerDocument.activeElement !== el("lookback-input")) el("lookback-input").value = comparisonCurve.lookback;
    el("lookback-unit").textContent = "根" + curveUnit();
    root.querySelector(".comparison-chart-heading h3").textContent = rolling() ? "相对上涨对比" : "累计涨跌幅对比";
    el("curve-context").textContent = rolling() ? `已应用：${rollingLabel()} · 含隐藏时段 · 缺端点留空` : "";
    root.querySelector(".comparison-baseline-control").firstChild.textContent = rolling() ? "统计 / 配色日期 " : "0轴日期 ";
    root.querySelector(".comparison-method p:nth-of-type(3)").textContent = (rolling() ? `纵轴为${rollingLabel()}。` : "纵轴为累计涨跌幅。") + "全部有效对象均绘制；概览保留峰谷并按需采样，高亮曲线加载完整数据。缺失位置不连接。";
    focusCanvas.setAttribute("aria-label", focusCanvas.getAttribute("aria-label").replace(/股票(?:累计涨跌幅|相对上涨)对比/, rolling() ? "股票相对上涨对比" : "股票累计涨跌幅对比"));
  }
  function applyComparisonCurve(value, notify = true) {
    if (!validCurve(value)) throw new Error("对比曲线模式或跨度无效，跨度须为1—3840的整数。");
    const changed = comparisonCurve.mode !== value.mode || comparisonCurve.lookback !== value.lookback;
    comparisonCurve = { mode: value.mode, lookback: value.lookback };
    el("lookback-input").value = comparisonCurve.lookback;
    el("lookback-input").removeAttribute("aria-invalid"); el("lookback-error").textContent = "";
    if (changed && active) { signature = ""; load(); }
    syncCurveControls(); syncSort();
    if (notify && changed) onComparisonCurveChange?.({ ...comparisonCurve });
  }
  function applyLookback(value) {
    const text = String(value).trim(), lookback = Number(text);
    if (!/^\d+$/.test(text) || !Number.isInteger(lookback) || lookback < 1 || lookback > 3840) {
      el("lookback-input").setAttribute("aria-invalid", "true");
      el("lookback-error").textContent = `跨度须为1—3840的整数；已应用值仍为${comparisonCurve.lookback}根${curveUnit()}。`;
      return;
    }
    applyComparisonCurve({ ...comparisonCurve, lookback });
  }
  function applyRoundingWindow() {
    if (stale) return;
    const raw = el("rounding-window").value.trim(), value = Number(raw);
    if (!raw || !Number.isInteger(value) || value < 20 || value > 3840) {
      el("rounding-window").setAttribute("aria-invalid", "true");
      el("rounding-error").textContent = `根数须为20—3840整数，当前仍使用${roundingWindow}根。`; return;
    }
    el("rounding-error").textContent = ""; el("rounding-window").removeAttribute("aria-invalid");
    if (value === roundingWindow) return;
    roundingWindow = value;
    try { window.localStorage.setItem(roundingPreferenceKey, JSON.stringify(value)); } catch { /* The current choice still works. */ }
    if (active) load(); else renderRows();
  }
  el("rounding-apply").addEventListener("click", applyRoundingWindow);
  el("rounding-window").addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); applyRoundingWindow(); } });
  for (const button of curveControls.querySelectorAll("[data-comparison-curve-mode]")) button.addEventListener("click", () => applyComparisonCurve({ ...comparisonCurve, mode: button.dataset.comparisonCurveMode }));
  for (const button of curveControls.querySelectorAll("[data-comparison-lookback]")) button.addEventListener("click", () => applyLookback(button.dataset.comparisonLookback));
  el("lookback-apply").addEventListener("click", () => applyLookback(el("lookback-input").value));
  el("lookback-input").addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); applyLookback(el("lookback-input").value); } });
  function setLoading(busy, title = "正在载入对比数据…", processed, total) {
    root.setAttribute("aria-busy", String(busy)); root.classList.toggle("is-loading", busy);
    loadingIndicator(busy, { title, processed, total });
  }
  function cancel() {
    comparisonStatistics.sync({ active, stale: true, context: null, stocks: [] });
    finishHeightResize();
    clearDetails();
    queuedSignature = null;
    endZoom(false);
    endDrag(null, false);
    ++generation;
    controller?.abort(); focusController?.abort();
    informationController?.abort(); informationController = null;
    informationPending = null; informationData = null; informationKey = null; informationError = "";
    controller = focusController = null; focusPending = null; pending = false;
    clearTimeout(timer); timer = null;
    invalidateBase();
    if (focusFrame !== null) cancelAnimationFrame(focusFrame);
    if (markerFrame !== null) cancelAnimationFrame(markerFrame);
    markerFrame = null;
    focusFrame = null;
    setLoading(false);
  }
  function pack(row) {
    return { ...row, segments: row.segments.map(segment => new Float64Array(segment.flat())) };
  }
  function readResult(data, keys, pointCount, timeline = [], expectedAnchor = null) {
    if (!data || !Array.isArray(data.series) || !Array.isArray(data.issues)) throw new Error("股票对比响应格式无效。");
    const anchor = expectedAnchor || timeline[0];
    if (rolling() ? data.curveMode !== "rolling" || data.lookback !== comparisonCurve.lookback || data.baselineAt !== null
      : (data.curveMode || "cumulative") !== "cumulative" || (data.baselineAt || timeline[0]) !== anchor) throw new Error("股票对比模式、跨度或0轴时间不一致。");
    const anchorIndex = rolling() ? -1 : timeline.indexOf(anchor);
    const expected = new Set(keys), found = new Set();
    for (const row of [...data.series, ...data.issues]) {
      if (!expected.has(row.key) || found.has(row.key)) throw new Error("股票对比响应包含重复或错误股票。");
      found.add(row.key);
    }
    if (found.size !== expected.size) throw new Error("股票对比响应缺少股票处理结果。");
    for (const row of data.series) {
      if (!Array.isArray(row.segments) || !row.segments.length || !Number.isFinite(row.lastPct) || !Number.isInteger(row.count) || row.count < 1 || row.count > pointCount) throw new Error("股票对比曲线格式无效。");
      let last = -1, anchored = anchorIndex < 0;
      for (const segment of row.segments) {
        if (!Array.isArray(segment) || !segment.length) throw new Error("股票对比断线数据无效。");
        for (const point of segment) {
          if (!Array.isArray(point) || point.length !== 2 || !Number.isInteger(point[0]) || point[0] <= last || point[0] >= pointCount || !Number.isFinite(point[1])) throw new Error("股票对比时间点无效。");
          if (point[0] === anchorIndex && point[1] === 0) anchored = true;
          last = point[0];
        }
      }
      if (!anchored) throw new Error("股票对比缺少统一的0%起点。");
    }
    if (data.issues.some(row => typeof row.reason !== "string")) throw new Error("股票对比缺失原因无效。");
    return data;
  }
  function updateStatus() {
    setLoading(pending, "正在载入对比数据…", processed, scope.length);
    const unit = scopeUnit();
    el("status").textContent = `${scopeLabel} · 已处理 ${processed.toLocaleString("zh-CN")} / ${scope.length.toLocaleString("zh-CN")} ${unit} · 参与 ${curves.size.toLocaleString("zh-CN")} ${unit} · 未参与 ${issues.size.toLocaleString("zh-CN")} ${unit}${pending ? " · 正在加载…" : " · " + (scope.length ? curves.size ? "对比完成" : "没有可参与对比的对象，请查看明细" : "当前列表为空")}。`;
    root.dataset.processed = processed; root.dataset.participating = curves.size; root.dataset.excluded = issues.size;
    syncInformation();
    scheduleRanking();
  }
  function roundingCell(curve, issue) {
    let status = "pending", label = "判断中…", reason = "正在加载当前窗口行情。", details = "";
    const value = curve?.roundingBottom, timeline = roundingPoints;
    if (stale) { label = "更新中…"; reason = "名单或行情正在更新，等待重新判断。"; }
    else if (issue && !curve) { status = "unavailable"; label = "无法判断"; reason = issue; }
    else if (curve && value === undefined) { status = "unknown"; label = "待更新"; reason = "服务未提供弧形底部结果，请重启后端后刷新。"; }
    else if (curve) {
      const matched = ["candidate", "breakout"].includes(value?.status);
      const metric = item => item === null || Number.isFinite(item) && item >= 0;
      const valid = value?.algorithmVersion === 1 && ["candidate", "breakout", "none", "unavailable"].includes(value.status)
        && value.matched === matched && value.window === roundingWindow && value.points === timeline.length && Number.isInteger(value.validPoints)
        && value.validPoints >= 0 && value.validPoints <= value.points && value.startAt === timeline[0] && value.endAt === timeline.at(-1)
        && typeof value.reason === "string" && (value.bottomAt === null || timeline.includes(value.bottomAt))
        && [value.fitPct, value.depthPct, value.recoveryPct, value.bottomWidthPct].every(metric)
        && (value.fitPct === null || value.fitPct <= 100) && (value.bottomWidthPct === null || value.bottomWidthPct <= 100)
        && (value.status === "unavailable" || value.points === roundingWindow && value.validPoints === roundingWindow)
        && (!matched || value.validPoints === roundingWindow && value.fitPct >= 85 && value.depthPct >= 2
          && value.recoveryPct >= 60 && value.bottomWidthPct >= 25 && value.bottomAt !== null);
      if (!valid) { status = "unknown"; label = "无法判断"; reason = "形态数据格式或时间范围不一致，请刷新后重试。"; }
      else {
        status = value.status;
        label = { candidate: "弧底候选", breakout: "弧底候选 · 价格突破", none: "未识别", unavailable: "数据不足" }[status];
        reason = [`最近${roundingWindow}根 ${value.startAt} — ${value.endAt}`, value.reason,
          value.bottomAt ? `最低收盘时点 ${value.bottomAt}` : "",
          ...[["拟合度", value.fitPct], ["深度", value.depthPct], ["回升比例", value.recoveryPct], ["底部宽度", value.bottomWidthPct]]
            .filter(([, number]) => Number.isFinite(number)).map(([name, number]) => `${name} ${number.toFixed(1)}%`)
        ].filter(Boolean).join("；");
        if (matched) details = `拟合 ${value.fitPct.toFixed(1)}% · 深度 ${value.depthPct.toFixed(1)}%`;
        else if (status === "unavailable") details = value.points < roundingWindow ? `历史仅 ${value.points}/${roundingWindow} 根` : `有效 ${value.validPoints}/${value.points} 根`;
      }
    }
    return `<td class="comparison-bottom-cell" data-comparison-rounding-bottom data-rounding-status="${status}" title="${esc(reason)}"><span class="comparison-bottom-label${status === "candidate" || status === "breakout" ? " is-match" : ""}${status === "breakout" ? " is-breakout" : ""}">${label}</span>${details ? `<small>${esc(details)}</small>` : ""}</td>`;
  }
  function turningCell(curve, issue) {
    let status = "pending", label = "判断中…", reason = "正在加载当前窗口行情。", details = "", side = "", type = "";
    const value = curve?.turningPattern, timeline = roundingPoints;
    if (stale) { label = "更新中…"; reason = "名单或行情正在更新，等待重新判断。"; }
    else if (issue && !curve) { status = "unavailable"; label = "无法判断"; reason = issue; }
    else if (curve && value === undefined) { status = "unknown"; label = "待更新"; reason = "服务未提供顶底特征结果，请重启后端后刷新。"; }
    else if (curve) {
      const matched = ["candidate", "breakout"].includes(value?.status);
      const validPattern = pattern => {
        if (!pattern || !Object.hasOwn(turningLabels, pattern.type) || !["bottom", "top"].includes(pattern.side)
            || !pattern.type.endsWith("-" + pattern.side) || !["candidate", "breakout"].includes(pattern.stage)
            || typeof pattern.reason !== "string" || ![pattern.fitPct, pattern.amplitudePct, pattern.recoveryPct, pattern.levelDistancePct].every(Number.isFinite)
            || pattern.fitPct < (pattern.type.startsWith("v-") || pattern.type.startsWith("rounding-") ? 85 : 80) || pattern.fitPct > 100
            || pattern.amplitudePct < 2 || pattern.recoveryPct < 60) return false;
        const broken = pattern.side === "bottom" ? pattern.levelDistancePct > 1e-9 : pattern.levelDistancePct < -1e-9;
        const count = pattern.type.startsWith("head-shoulders-") || pattern.type.startsWith("triple-") ? 5 : pattern.type.startsWith("double-") ? 3 : 1;
        if (value.algorithmVersion === 2 && (!Number.isInteger(pattern.points) || pattern.points < 12 || pattern.points > timeline.length
            || pattern.type.startsWith("rounding-") && pattern.points < 20
            || pattern.startAt !== timeline[timeline.length - pattern.points] || pattern.endAt !== timeline.at(-1))) return false;
        return (pattern.stage === "breakout") === broken && Array.isArray(pattern.keyPoints) && pattern.keyPoints.length === count
          && pattern.keyPoints.every((point, index) => point && timeline.includes(point.at)
            && (value.algorithmVersion !== 2 || point.at >= pattern.startAt)
            && point.role === (index % 2 === 0 ? pattern.side === "bottom" ? "low" : "high" : pattern.side === "bottom" ? "high" : "low")
            && (!index || point.at > pattern.keyPoints[index - 1].at));
      };
      const valid = [1, 2].includes(value?.algorithmVersion) && ["candidate", "breakout", "none", "unavailable"].includes(value.status)
        && value.matched === matched && value.window === roundingWindow && value.points === timeline.length && Number.isInteger(value.validPoints)
        && value.validPoints >= 0 && value.validPoints <= value.points && value.startAt === timeline[0] && value.endAt === timeline.at(-1)
        && typeof value.reason === "string" && Array.isArray(value.patterns) && value.patterns.length <= 10
        && value.patterns.every(validPattern) && new Set(value.patterns.map(pattern => pattern.type)).size === value.patterns.length
        && (value.status === "unavailable" || value.points === roundingWindow && value.validPoints === roundingWindow)
        && (matched ? value.patterns.length > 0 && value.type === value.patterns[0].type && value.side === value.patterns[0].side
          && value.status === value.patterns[0].stage : value.patterns.length === 0 && value.type === null && value.side === null);
      if (!valid) { status = "unknown"; label = "无法判断"; reason = "形态数据格式或时间范围不一致，请刷新后重试。"; }
      else {
        status = value.status; reason = `最近${roundingWindow}根 ${value.startAt} — ${value.endAt}；${value.reason}`;
        label = status === "unavailable" ? "数据不足" : "未识别";
        if (matched) {
          const primary = value.patterns[0]; side = primary.side; type = primary.type; label = turningLabels[type];
          const stage = pattern => pattern.stage === "breakout" ? pattern.side === "bottom" ? "价格上破" : "价格下破" : "候选";
          details = `${side === "bottom" ? "底部" : "顶部"}候选 · ${stage(primary)} · 拟合 ${primary.fitPct.toFixed(1)}%`;
          if (primary.stage === "candidate") details = `${side === "bottom" ? "底部" : "顶部"}候选 · 拟合 ${primary.fitPct.toFixed(1)}%`;
          if (value.algorithmVersion === 2) details += ` · 匹配${primary.points}根`;
          if (value.patterns.length > 1) details += ` · 另${value.patterns.length - 1}种`;
          reason += "；" + value.patterns.map(pattern => `${turningLabels[pattern.type]}（${stage(pattern)}）：${pattern.reason}${value.algorithmVersion === 2 ? `；匹配区间 ${pattern.startAt} — ${pattern.endAt}（${pattern.points}根，回看${roundingWindow}根）` : ""}；拟合度 ${pattern.fitPct.toFixed(1)}%；形态幅度 ${pattern.amplitudePct.toFixed(1)}%；右侧恢复 ${pattern.recoveryPct.toFixed(1)}%；末收相对颈线／前缘 ${pattern.levelDistancePct.toFixed(2)}%；关键时点 ${pattern.keyPoints.map(point => `${point.role === "low" ? "低" : "高"} ${point.at}`).join("、")}`).join("；");
        } else if (status === "unavailable") details = value.points < roundingWindow ? `历史仅 ${value.points}/${roundingWindow} 根` : `有效 ${value.validPoints}/${value.points} 根`;
      }
    }
    return `<td class="comparison-bottom-cell comparison-turning-cell" data-comparison-turning-pattern data-turning-status="${status}" data-turning-type="${type}" data-turning-side="${side}" title="${esc(reason)}"><span class="comparison-bottom-label${side ? " is-" + side : ""}${status === "breakout" ? " is-breakout" : ""}">${label}</span>${details ? `<small>${esc(details)}</small>` : ""}</td>`;
  }
  function renderRows() {
    const timeline = roundingPoints;
    const legacyTurning = [...curves.values()].some(curve => curve.turningPattern?.algorithmVersion === 1);
    el("rounding-heading").textContent = `弧形底部（${roundingWindow}根）`;
    el("turning-heading").textContent = `顶底特征（${roundingWindow}根）`;
    el("rounding-context").textContent = timeline.length ? `顶底特征／弧形底部 · 回看${roundingWindow}根${curveUnit()}（含窗口末根、隐藏时段） · ${timeline[0]} — ${timeline.at(-1)} · 已加载${timeline.length}根 · 顶底特征识别近期局部形态，弧底列按全区间判断。光标移动不改变判断截止点；悬停结果查看匹配区间及依据。${legacyTurning ? " 当前服务仍使用旧版整段识别；重启后端启用局部识别。" : ""}` : "顶底特征／弧形底部：等待当前窗口行情。";
    const query = el("search").value.trim().toLowerCase();
    const matches = sortStocks(scope).filter(stock => !query || [stock.name, stock.code, stock.key].some(value => value.toLowerCase().includes(query)));
    const pages = Math.max(1, Math.ceil(matches.length / 60)); page = Math.max(0, Math.min(page, pages - 1));
    el("rows").innerHTML = matches.slice(page * 60, (page + 1) * 60).map(stock => {
      const curve = curves.get(stock.key), issue = issues.get(stock.key);
      const recentRow = recent.get(stock.key), windowValue = windowReturn(stock.key), detail = detailReading(stock.key);
      const pointCount = cursorIndex === null ? context?.timeline.length : cursorIndex + 1;
      const reading = value => `<span class="${value > 0 ? "up" : value < 0 ? "down" : "flat"}">${Number.isFinite(value) ? signed(value) : "—"}</span>`;
      const rangeCells = Object.entries(returnRanges).map(([name, label]) => {
        const value = recentRow?.ranges?.[name], span = recentRanges?.[name];
        const detail = span?.start && span.end ? `${span.start} 收盘 → ${span.end} 收盘 · ${recentCalendar}` : "";
        return `<td data-comparison-return="${name}" title="${esc([label, detail, value?.reason || (value ? "" : "区间数据正在加载"), value?.meta?.factorWarning].filter(Boolean).join(" · "))}">${reading(value?.returnPct)}</td>`;
      }).join("");
      const forwardCells = Object.entries(forwardRanges).map(([name, label]) => {
        const value = recentRow?.forwardRanges?.[name], span = recentForwardRanges?.[name];
        const detail = span?.start && span.end ? `${span.start} 收盘 → ${span.end} 收盘 · ${recentCalendar}` : "";
        return `<td data-comparison-return="${name}" title="${esc([label, detail, value?.reason || (value ? "" : "区间数据正在加载"), value?.meta?.factorWarning].filter(Boolean).join(" · "))}">${Number.isFinite(value?.returnPct) ? reading(value.returnPct) : ""}</td>`;
      }).join("");
      const rangeIssues = Object.entries(returnRanges).filter(([name]) => recentRow?.ranges?.[name]?.reason);
      const reasons = [...new Set(rangeIssues.map(([name]) => recentRow.ranges[name].reason))];
      const rangeStatus = rangeIssues.length ? "；区间缺失：" + rangeIssues.map(([, label]) => label).join("、") + "；" + reasons.join("；") : "";
      const customIssue = sort.mode === "recent" && !Object.hasOwn(returnRanges, "recent" + sort.days) && recentRow?.reason;
      return `<tr data-comparison-row="${stock.key}" tabindex="0" aria-label="高亮 ${esc(stock.name)} ${esc(stock.code)}"${highlighted === stock.key ? ' class="comparison-selected"' : ""}><th scope="row"><button class="text-button" type="button" data-comparison-key="${stock.key}" aria-pressed="${highlighted === stock.key}"><i class="comparison-color" title="${esc(colorDescription(stock))}" style="background:${color(stock.key)}"></i>${esc(stock.name)} ${esc(stock.code)}${kind(stock) !== "股票" ? `<small class="comparison-kind">${kind(stock)}</small>` : ""}</button></th>${rangeCells}<td data-comparison-return="window" title="${esc(windowValue === null ? detailReason(stock.key) : "")}">${reading(windowValue)}</td>${forwardCells}<td data-comparison-market-cap title="${esc(capDescription(stock))}">${kind(stock) === "股票" ? esc(capText(stock.key)) : "—"}</td>${roundingCell(curve, issue)}${turningCell(curve, issue)}<td data-comparison-detail-at>${esc(detail?.lastAt || "—")}</td><td data-comparison-detail-coverage>${detail ? `${detail.count} / ${pointCount}` : "—"}</td><td>${esc(issue || detailIssues.get(stock.key) || (detail ? detail.missing ? "参与，含缺失时点" : "参与" : curve ? "光标时点数据正在加载" : "等待加载"))}${curve?.meta?.factorWarning ? "；" + esc(curve.meta.factorWarning) : ""}${esc(rangeStatus)}${customIssue ? "；最近" + sort.days + "日：" + esc(customIssue) : ""}</td></tr>`;
    }).join("") || `<tr><td colspan="${Object.keys(dailyRanges).length + 8}">没有匹配的股票</td></tr>`;
    el("page").textContent = `${page + 1} / ${pages} · ${matches.length.toLocaleString("zh-CN")}${scopeUnit()}`;
    el("prev").disabled = page === 0; el("next").disabled = page === pages - 1;
  }
  function scheduleRows() {
    scheduleRanking();
  }
  function highlightedText() {
    const stock = scope.find(stock => stock.key === highlighted), curve = curves.get(highlighted);
    for (const button of root.querySelectorAll("[data-comparison-clear-selection]")) button.disabled = !stock;
    el("highlight").style.color = stock ? color(stock.key) : "";
    el("highlight").title = stock ? colorDescription(stock) : "";
    el("highlight").textContent = !stock ? "点击左侧股票或图中曲线高亮查看。" : `${stock.name} ${stock.code} · ${issues.get(highlighted) || (curve ? `末点 ${signed(curve.lastPct)} · 截至 ${curve.lastAt}${exactKey === highlighted ? " · 完整曲线" : focusError ? " · " + focusError : " · 正在加载完整曲线…"}` : "等待加载")}`;
    if (stock && intervalColors.basis === "interval") el("highlight").textContent += " · " + intervalColors.description(stock.key);
    syncInformation();
    // Ranking the whole scope is O(n log n) and blocks input. Large progressive
    // loads already refresh the legend through the debounced ranking timer.
    if (!(pending && scope.length > 240)) renderLegend();
  }
  function informationSnapshots(data, captured) {
    if (!["week", "month"].includes(captured.period) || !Array.isArray(data.dailyBars)) {
      return new Map(data.bars.map(bar => [bar.date + " " + bar.time, bar]));
    }
    const periodKey = date => {
      if (captured.period === "month") return date.slice(0, 7);
      const day = new Date(date + "T00:00:00Z");
      day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      return day.toISOString().slice(0, 10);
    };
    const groups = new Map();
    for (const bar of [...data.dailyBars].sort((a, b) => a.date.localeCompare(b.date))) {
      const key = periodKey(bar.date);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(bar);
    }
    const snapshots = new Map();
    for (const at of captured.fullTimeline || captured.timeline) {
      const date = at.slice(0, 10), time = at.slice(11);
      const bars = (groups.get(periodKey(date)) || []).filter(bar => bar.date <= date);
      const last = bars.at(-1);
      if (!last || last.date !== date || last.time !== time) continue;
      snapshots.set(at, { ...last, o: bars[0].o, h: Math.max(...bars.map(bar => bar.h)), l: Math.min(...bars.map(bar => bar.l)),
        v: bars.reduce((sum, bar) => sum + bar.v, 0),
        amount: bars.every(bar => Number.isFinite(bar.amount)) ? bars.reduce((sum, bar) => sum + bar.amount, 0) : null });
    }
    return snapshots;
  }
  async function loadInformation() {
    const key = highlighted;
    if (!active || stale || !getStockInformation || !context?.timeline?.length || !scope.some(stock => stock.key === key)
        || informationKey === key || informationPending === key || informationError) return;
    informationController?.abort(); const abort = new AbortController(); informationController = abort;
    informationPending = key;
    const token = generation, captured = context;
    try {
      const cacheKey = JSON.stringify([key, captured.period, captured.adjust, captured.baselineDate, captured.cycleContext]);
      const shouldRefresh = informationRefresh && !refreshedInfoKeys.has(cacheKey);
      const data = !shouldRefresh && infoCache.has(cacheKey) ? infoCache.get(cacheKey) : await getStockInformation(key, captured, { signal: abort.signal, refresh: shouldRefresh });
      if (!active || token !== generation || key !== highlighted || abort.signal.aborted) return;
      if (!data || data.key !== key || !Array.isArray(data.bars) || data.meta?.period && data.meta.period !== captured.period) throw new Error("所选股票行情信息不匹配。");
      informationData = { ...data, byAt: informationSnapshots(data, captured) }; informationKey = key;
      if (shouldRefresh) refreshedInfoKeys.add(cacheKey);
      if (data.meta?.synthetic) memberCoverage.innerHTML = `<summary>行业指数覆盖详情 · ${data.meta.memberTotal}只</summary><p class="section-note">基准日期 ${esc(data.meta.baselineDate)} · ${esc(data.meta.industryLevel)} · ${esc(data.meta.notice)}</p><div class="table-scroll"><table class="market-table"><thead><tr><th>交易日</th><th>有效 / 缺失</th><th>缺失原因</th></tr></thead><tbody>${(data.coverage || []).map(day => `<tr><td>${esc(day.date)}</td><td>${day.eligible} / ${day.missing}</td><td>${esc(day.issues.map(issue => issue.name + "：" + issue.reason).join("；") || "完整")}</td></tr>`).join("")}</tbody></table></div>`;
      infoCache.set(cacheKey, data); if (infoCache.size > 8) infoCache.delete(infoCache.keys().next().value);
    } catch (error) {
      if (token === generation && key === highlighted && !abort.signal.aborted) informationError = error.message;
    } finally {
      if (token === generation && informationController === abort && ownerDocument.defaultView?.document) {
        informationPending = null; syncInformation(); onInformationChange?.(); paintMarkers(); paintFocus();
      }
    }
  }
  function syncInformation() {
    const labelKey = [comparisonCurve.mode, comparisonCurve.lookback, context?.period, cursorIndex === null].join(":");
    if (labelKey !== informationLabelKey) {
      informationLabelKey = labelKey;
      headingLabel.textContent = currentReturnLabel() + " ";
      info("value").previousElementSibling.textContent = rolling() ? rollingLabel() : "累计涨跌幅";
      info("baseline").previousElementSibling.textContent = rolling() ? "计算口径 / 固定日期" : "统一起点";
    }
    const resolvedBaseline = resolveBaseline();
    intervalColors.sync({ active, stale: stale || filtering, stocks: scope, reference: context?.stockKey,
      inputDate: baselineDate, anchorDate: (baselineDate ? resolvedBaseline.at : context?.timeline?.[0])?.slice(0, 10) || "",
      error: resolvedBaseline.error, adjust: context?.adjust || getControls().adjust, syntheticBaseline: context?.baselineDate });
    const shouldRefreshBaseline = baselineRefresh && active && !stale && !filtering;
    baselineStatistics.sync({ active, stale: stale || filtering, baselineDate, anchorDate: resolvedBaseline.at?.slice(0, 10) || "",
      currentStock: (stale || filtering ? getScope().stocks : scope).find(stock => stock.key === highlighted),
      cursor: cursorIndex === null ? null : { at: context?.timeline?.[cursorIndex], pinned: cursorPinned },
      error: resolvedBaseline.error, stocks: stale || filtering ? getScope().stocks : scope, scopeLabel, reference: context?.stockKey,
      adjust: context?.adjust || getControls().adjust, syntheticBaseline: context?.baselineDate, refresh: shouldRefreshBaseline });
    if (shouldRefreshBaseline) baselineRefresh = false;
    if (!active || !informationRoot) return;
    memberCoverage.hidden = stale || informationKey !== highlighted || !informationData?.meta?.synthetic;
    const fullscreenPanel = ownerDocument.fullscreenElement === root.querySelector(".comparison-panel") ? ownerDocument.fullscreenElement : null;
    const target = fullscreenPanel || informationRoot;
    if (information.parentElement !== target) { if (fullscreenPanel) target.append(information); else target.replaceChildren(information); }
    const stock = scope.find(row => row.key === highlighted), curve = curves.get(highlighted), range = getChartWindow(), controls = getControls();
    const index = kind(stock) !== "股票", unit = index ? "点" : "元";
    el("price").nextElementSibling.textContent = unit;
    info("ohlc").previousElementSibling.textContent = "开高低收 / " + unit;
    info("volume").previousElementSibling.textContent = "成交量 / " + (index ? informationKey === highlighted && informationData?.meta?.volumeUnit || "原始量" : "股");
    root.querySelector(".badge").textContent = scopeKindLabel;
    root.querySelector(".comparison-detail h3").textContent = scopeUnitValue === "项" ? "对象与覆盖明细" : "股票与覆盖明细";
    root.setAttribute("aria-label", scopeKindLabel);
    el("name").textContent = stock?.name || "股票对比"; el("code").textContent = stock?.code || "";
    root.querySelector("[data-list-membership]").hidden = !stock;
    const last = !stale && informationKey === highlighted ? informationData?.bars.at(-1) : null;
    el("price").textContent = last ? last.c.toFixed(2) : "—";
    el("price").title = last ? `行情截至 ${last.date} ${last.time}` : !stock ? "未选择股票" : informationError || "正在加载所选股票行情";
    const windowValue = windowReturn(highlighted); el("return").textContent = Number.isFinite(windowValue) ? signed(windowValue) : "—";
    el("return").className = windowValue > 0 ? "up" : windowValue < 0 ? "down" : "flat";
    info("title").textContent = stock ? `${stock.name} ${stock.code} · ${controls.periodLabel || controls.periods?.[controls.period] || context?.periodLabel || "股票对比"}` : "股票对比 · 图表信息";
    info("period").textContent = controls.periodLabel || controls.periods?.[controls.period] || context?.periodLabel || "—";
    info("window").innerHTML = range?.start ? `<span class="comparison-date">${esc(range.labelStart || range.start)}</span> — <span class="comparison-date">${esc(range.end)}</span>` : "—";
    info("scope").textContent = `${scopeLabel || "当前列表"} · ${curves.size} / ${scope.length}${scopeUnit()}参与`;
    info("market-cap").textContent = capDescription(stock);
    info("baseline").textContent = stale ? "正在更新…" : !context?.timeline?.length ? "—" : baselineText();
    info("coverage").textContent = stale ? "正在更新…" : curve ? `${curve.count} / ${context.timeline.length}个参考点 · 缺失 ${curve.missing || 0}个` : issues.get(highlighted) || (stock ? "等待加载" : "未选择股票");
    info("status").textContent = stale ? "行情窗口正在更新，请等待新的股票信息。" : informationError ? "所选股票行情信息加载失败：" + informationError
      : !context?.timeline?.length ? "当前窗口没有可见的已收盘K线。" : stock ? (issues.get(highlighted) || (pending ? "正在加载对比数据…" : "所选" + kind(stock) + "行情")) : "点击左侧对象查看信息。";
    const at = stale ? null : cursorIndex === null ? rolling() ? context?.timeline?.at(-1) : curve?.lastAt || context?.timeline?.at(-1) : context?.timeline?.[cursorIndex];
    const value = stale ? null : rolling() ? (curve?.sampled && cursorIndex !== null && exactKey === highlighted ? pointValue(exact, cursorIndex) : windowReturn(highlighted)) : cursorIndex === null ? curve?.lastPct ?? null : exactKey === highlighted ? pointValue(exact, cursorIndex) : null;
    info("at").textContent = at ? at + (cursorPinned ? " · 已固定" : "") : "—";
    info("value").textContent = stale ? "正在更新…" : value === null ? cursorIndex !== null && exactKey === highlighted ? "该时点无行情" : curve && cursorIndex !== null ? focusError || "精确数据加载中…" : "—" : signed(value);
    info("value").className = value > 0 ? "up" : value < 0 ? "down" : "flat";
    const bar = informationKey === highlighted && at ? informationData?.byAt.get(at) : null;
    const loading = !stock ? "—" : stale ? "正在更新…" : informationError ? "—" : informationKey !== highlighted ? getStockInformation ? "行情信息加载中…" : "—" : "该时点无行情";
    info("ohlc").textContent = bar ? [bar.o, bar.h, bar.l, bar.c].map(value => value.toFixed(2)).join(" / ") : loading;
    info("change").textContent = bar ? signed((bar.c / bar.o - 1) * 100) : loading;
    info("volume").textContent = bar && Number.isFinite(bar.v) ? bar.v.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : bar ? "成交量缺失" : loading;
    info("amount").textContent = bar && Number.isFinite(bar.amount) ? bar.amount.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : bar ? "成交额缺失" : loading;
    const details = at ? [...(markerDetails.get(at.slice(0, 10)) || []), ...(markerDetails.get(at) || [])] : [];
    info("markers").textContent = details.length ? `图表标记（时间参考：${context.stockName}）：` + details.join("；") : "";
    loadInformation();
  }
  async function loadExact(refresh = false) {
    const key = highlighted;
    if (!active || !context || !curves.has(key) || focusPending === key || exactKey === key || focusError) return;
    focusController?.abort(); const abort = new AbortController(); focusController = abort;
    exact = null; exactKey = null; focusError = ""; focusPending = key;
    const token = generation, captured = context;
    try {
      const data = readResult(await request("/api/stock-comparison/query", { method: "POST", signal: abort.signal,
        body: withAnchor({ codes: [key], period: captured.period, adjust: captured.adjust, baselineDate: captured.baselineDate, cycleContext: captured.cycleContext, timeline: captured.timeline, maxPoints: 0, refresh }) }), [key], captured.timeline.length, captured.timeline, anchorAt);
      if (!active || token !== generation || highlighted !== key || abort.signal.aborted) return;
      if (data.series.length) { exact = pack(data.series[0]); exactKey = key; }
      else focusError = data.issues[0].reason;
    } catch (error) {
      if (token === generation && highlighted === key && !abort.signal.aborted) focusError = error.message;
    } finally {
      if (token === generation && focusController === abort) {
        focusPending = null; highlightedText(); paintFocus();
      }
    }
  }
  function highlight(key, notify = true, selectStats = true) {
    if (key !== null && !getScope().stocks.some(stock => stock.key === key)) return;
    selectionCleared = key === null;
    if (highlighted !== key) {
      focusController?.abort(); focusController = null; focusPending = null; exact = null; exactKey = null; focusError = "";
      informationController?.abort(); informationController = null; informationPending = null; informationData = null; informationKey = null; informationError = "";
    }
    highlighted = key;
    highlightedText(); renderRows(); paintFocus(); loadExact();
    if (selectStats || key === null) baselineStatistics.select(key);
    if (key === null) { paintMarkers(); onInformationChange?.(); }
    if (notify) onHighlight?.(key);
  }
  function showEmptyScope() {
    cancel();
    signature = ""; queuedSignature = null; stale = false;
    scope = []; processed = 0; pending = false; page = 0; extent = [0, 0]; geometry = null;
    curves.clear(); issues.clear(); marketCaps.clear(); clearDetails();
    highlighted = null; exact = null; exactKey = null; focusError = "";
    cursorIndex = null; cursorPinned = false; selectionCleared = false;
    root.dataset.empty = "true"; root.dataset.drawn = "0";
    root.dataset.processed = "0"; root.dataset.participating = "0"; root.dataset.excluded = "0";
    clearPlot();
    el("rows").replaceChildren(); el("legend").replaceChildren(); el("page").textContent = "";
    el("range").textContent = `${scopeLabel} · 当前列表为空`;
    clearRecent();
    setLoading(false); updateStatus(); highlightedText(); syncWindowControls();
    syncComparisonStatistics(); syncInformation();
  }
  async function load(refresh = false) {
    if (!active) return;
    if (refresh) { baselineStatistics.refresh(); intervalColors.refresh(); }
    if (refresh) { infoCache.clear(); recentCache.clear(); }
    if (getControls().filtering) { setFiltering(true); return; }
    const next = getContext(), nextScope = getScope();
    const nextKey = contextKey(next, nextScope.stocks);
    if (!refresh && nextKey === signature && (pending || processed === scope.length)) return;
    cancel(); signature = nextKey; context = next; roundingPoints = roundingTimeline(context); scope = [...nextScope.stocks]; scopeLabel = nextScope.label; syncScopeMetadata();
    root.dataset.empty = "false";
    if (refresh) infoCache.clear();
    refreshedInfoKeys.clear();
    stale = false; informationRefresh = refresh; baselineRefresh = refresh;
    cursorIndex = null; cursorPinned = false;
    loadRecent(refresh);
    curves.clear(); issues.clear(); marketCaps.clear(); rebuildColors(); processed = 0; page = 0; extent = [0, 0]; geometry = null;
    root.dataset.drawn = 0;
    exact = null; exactKey = null; focusError = ""; cursorIndex = null; cursorPinned = false;
    clearPlot();
    syncWindowControls();
    if (!scope.length) { showEmptyScope(); return; }
    if (!context?.timeline?.length) {
      el("range").textContent = "跟随行情分析当前窗口";
      el("status").textContent = "当前行情窗口没有可见的已收盘K线。请返回行情分析选择有数据的股票或显示时段。";
      root.dataset.processed = 0; root.dataset.participating = 0; root.dataset.excluded = 0;
      el("rows").replaceChildren(); el("page").textContent = ""; clearPlot(); highlightedText(); return;
    }
    el("range").textContent = `跟随 ${context.stockName} · ${context.periodLabel} · ${context.timeline[0]} — ${context.timeline.at(-1)}`;
    const resolved = resolveBaseline(context);
    if (!rolling() && baselineDate && !resolved.at) {
      anchorAt = null; root.dataset.baseline = "";
      el("baseline").textContent = baselineText();
      el("status").textContent = el("baseline").textContent;
      root.dataset.processed = 0; root.dataset.participating = 0; root.dataset.excluded = 0;
      el("rows").replaceChildren(); el("legend").replaceChildren(); el("page").textContent = "";
      pending = false; setLoading(false);
      highlightedText(); syncWindowControls(); return;
    }
    anchorAt = resolved.at; root.dataset.baseline = anchorAt || "";
    pending = true;
    syncComparisonStatistics(refresh, true);
    el("baseline").textContent = baselineText();
    if (!selectionCleared && !scope.some(stock => stock.key === highlighted)) highlighted = scope.some(stock => stock.key === context.stockKey) ? context.stockKey : scope[0]?.key || null;
    onHighlight?.(highlighted);
    const abort = new AbortController(); controller = abort; const token = generation;
    let offset = 0;
    rebuildColors(); updateStatus(); renderRows(); highlightedText(); scheduleBase();
    async function worker() {
      while (active && token === generation && offset < scope.length) {
        const keys = scope.slice(offset, offset += 8).map(stock => stock.key);
        try {
          const data = readResult(await request("/api/stock-comparison/query", { method: "POST", signal: abort.signal,
            body: withAnchor({ codes: keys, period: next.period, adjust: next.adjust, baselineDate: next.baselineDate, cycleContext: next.cycleContext, timeline: next.timeline, maxPoints: 800, includeMarketCaps: true, refresh }) }), keys, next.timeline.length, next.timeline, anchorAt);
          if (token !== generation || abort.signal.aborted) return;
          readMarketCaps(data, keys);
          for (const row of data.series) {
            const curve = pack(row); curves.set(row.key, curve);
            for (const segment of curve.segments) for (let i = 1; i < segment.length; i += 2) {
              extent[0] = Math.min(extent[0], segment[i]); extent[1] = Math.max(extent[1], segment[i]);
            }
          }
          for (const issue of data.issues) issues.set(issue.key, issue.reason);
        } catch (error) {
          if (token !== generation || abort.signal.aborted) return;
          for (const key of keys) issues.set(key, error.message);
        }
        processed += keys.length; updateStatus(); scheduleRows(); highlightedText(); scheduleBase(); loadExact(refresh);
        // Yield even when all responses are cached or mocked, keeping input live.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    await Promise.all([worker(), worker()]);
    if (active && token === generation) { pending = false; detailIndex = null; rebuildColors(); updateStatus(); renderRows(); highlightedText(); scheduleBase(); paintFocus(); syncComparisonStatistics(refresh); }
  }
  function clearPlot() {
    invalidateBase();
    markerSvg.replaceChildren(); filterSvg.replaceChildren(); markers = []; markerDetails.clear();
    syncFilterLocation();
    timeAxis.replaceChildren(); timeAxis.hidden = true;
    timeAxisSummaryTrack.replaceChildren(); timeAxisSummary.hidden = true;
    root.dataset.markers = 0;
    for (const canvas of [baseCanvas, focusCanvas]) {
      try { canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height); } catch { /* The textual coverage remains usable without Canvas. */ }
    }
    el("cursor").textContent = "";
    el("marker-reading").textContent = "";
  }
  function configure(canvas, width, height) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    const drawing = canvas.getContext("2d");
    drawing?.setTransform(ratio, 0, 0, ratio, 0, 0);
    return drawing;
  }
  function renderTimeAxis(geo) {
    const timeline = context?.timeline || [];
    if (!timeline.length) {
      timeAxis.replaceChildren(); timeAxis.hidden = true;
      timeAxisSummaryTrack.replaceChildren(); timeAxisSummary.hidden = true;
      return [];
    }
    const compact = geo.width < 620, intraday = !["day", "week", "month", "cycle"].includes(context.period);
    const span = Math.max(1, geo.right - geo.left), minimumSpacing = compact ? 88 : 132;
    const fitted = Math.max(2, Math.min(7, Math.floor(span / minimumSpacing) + 1));
    const count = Math.min(timeline.length, fitted);
    const indices = [...new Set(Array.from({ length: count }, (_, i) =>
      Math.round(i * (timeline.length - 1) / Math.max(1, count - 1))))];
    timeAxis.hidden = false; timeAxis.replaceChildren();
    timeAxisSummary.hidden = false; timeAxisSummaryTrack.replaceChildren();
    const ticks = indices.map((index, position) => {
      const at = timeline[index], tick = document.createElement("span"), label = document.createElement("span");
      tick.className = "comparison-time-tick" + (position === 0 ? " is-first" : position === indices.length - 1 ? " is-last" : "");
      tick.dataset.comparisonTimeTick = ""; tick.dataset.index = String(index); tick.dataset.at = at;
      tick.style.left = `${(geo.x(index) - geo.left) / span * 100}%`;
      label.className = "comparison-time-tick-label";
      label.textContent = compact ? at.slice(5, intraday ? 16 : 10) : intraday ? at.slice(0, 16) : at.slice(0, 10);
      tick.title = at; tick.append(label); timeAxis.append(tick);
      const summaryTick = tick.cloneNode(true);
      summaryTick.dataset.comparisonTimeAxisSummaryTick = "";
      timeAxisSummaryTrack.append(summaryTick);
      return { index, at, x: geo.x(index) };
    });
    timeAxis.dataset.count = String(ticks.length);
    return ticks;
  }
  function drawCurve(drawing, curve, geo, alpha, lineWidth, lineDash) {
    drawing.strokeStyle = color(curve.key); drawing.fillStyle = color(curve.key); drawing.globalAlpha = alpha; drawing.lineWidth = lineWidth;
    drawing.setLineDash(lineDash);
    for (const segment of curve.segments) {
      drawing.beginPath();
      for (let i = 0; i < segment.length; i += 2) {
        const x = geo.x(segment[i]), y = geo.y(segment[i + 1]);
        if (!i) drawing.moveTo(x, y); else drawing.lineTo(x, y);
      }
      drawing.stroke();
      if (segment.length === 2) { drawing.beginPath(); drawing.arc(geo.x(segment[0]), geo.y(segment[1]), 2, 0, Math.PI * 2); drawing.fill(); }
    }
    drawing.setLineDash([]); drawing.globalAlpha = 1;
  }
  function scheduleBase() {
    if (!active || !context || stale) return;
    baseDirty = true;
    if (baseDrawing || paintTimer !== null) return;
    paintTimer = setTimeout(() => { paintTimer = null; paintBase(); }, 250);
  }
  function invalidateBase() {
    ++paintVersion;
    clearTimeout(paintTimer); paintTimer = null;
    if (baseFrame !== null) cancelAnimationFrame(baseFrame);
    baseFrame = null; baseDrawing = baseDirty = false;
  }
  function drawingRows() {
    // Scope order breaks ties, independent of asynchronous response arrival or list ranking.
    const rows = scope.map(stock => curves.get(stock.key)).filter(Boolean);
    const metric = curve => Number.isFinite(curve.drawMetrics?.[drawMetric]) ? curve.drawMetrics[drawMetric] : null;
    return rows.sort((a, b) => {
      const left = metric(a), right = metric(b);
      return left === null ? right === null ? 0 : -1 : right === null ? 1 : left - right;
    });
  }
  function paintBase() {
    if (!active || !context || stale) return;
    baseDirty = false; baseDrawing = true;
    const token = ++paintVersion, bounds = baseCanvas.parentElement.getBoundingClientRect();
    const width = Math.max(280, bounds.width), height = Math.max(300, bounds.height || 420);
    const pad = Math.max(1, (extent[1] - extent[0]) * .08), min = extent[0] - pad, max = extent[1] + pad;
    const geo = { ...window.ComparisonStats.timeGeometry(width, context.timeline.length), height, top: 22, bottom: height - 42,
      y: value => height - 42 - (value - min) / (max - min) * (height - 64) };
    const timeTicks = renderTimeAxis(geo);
    let drawing, buffer;
    try {
      buffer = document.createElement("canvas"); drawing = configure(buffer, width, height);
      if (!drawing) throw new Error();
    } catch {
      baseDrawing = false; el("cursor").textContent = "浏览器不支持Canvas，可在下方明细查看股票表现。"; return;
    }
    drawing.font = "12px sans-serif"; drawing.fillStyle = "#91a1b8";
    drawing.strokeStyle = "#223247"; drawing.lineWidth = 1;
    for (const tick of timeTicks) {
      drawing.beginPath(); drawing.moveTo(tick.x, geo.top); drawing.lineTo(tick.x, geo.bottom); drawing.stroke();
    }
    for (let tick = 0; tick <= 4; tick++) {
      const value = min + (max - min) * tick / 4, y = geo.y(value);
      drawing.strokeStyle = "#253448"; drawing.lineWidth = 1; drawing.beginPath(); drawing.moveTo(geo.left, y); drawing.lineTo(geo.right, y); drawing.stroke();
      drawing.textAlign = "right"; drawing.fillText(value.toFixed(1) + "%", geo.left - 8, y + 4);
    }
    drawing.strokeStyle = "#8195ae"; drawing.setLineDash([4, 4]); drawing.beginPath(); drawing.moveTo(geo.left, geo.y(0)); drawing.lineTo(geo.right, geo.y(0)); drawing.stroke(); drawing.setLineDash([]);
    const rows = drawingRows(); let index = 0;
    function step() {
      if (!active || token !== paintVersion) return;
      baseFrame = null;
      const deadline = performance.now() + 8;
      do { if (index < rows.length) drawCurve(drawing, rows[index++], geo, .35, 1, [6, 4]); } while (index < rows.length && performance.now() < deadline);
      if (index < rows.length) { baseFrame = requestAnimationFrame(step); return; }
      const output = configure(baseCanvas, width, height);
      output?.drawImage(buffer, 0, 0, width, height);
      geometry = geo; baseDrawing = false; paintMarkers(); paintFocus();
      root.dataset.drawn = rows.length;
      if (baseDirty) scheduleBase();
    }
    baseFrame = requestAnimationFrame(step);
  }
  function pointValue(curve, index, forPicking = false) {
    for (const segment of curve.segments) {
      if (index < segment[0] || index > segment[segment.length - 2]) continue;
      let low = 0, high = segment.length / 2 - 1;
      while (low <= high) {
        const middle = (low + high) >> 1, at = segment[middle * 2];
        if (at === index) return segment[middle * 2 + 1];
        if (at < index) low = middle + 1; else high = middle - 1;
      }
      // Interpolation only hits the drawn stroke. Displayed quotes stay exact.
      if (forPicking && low > 0 && low < segment.length / 2) {
        const before = (low - 1) * 2, after = low * 2;
        return segment[before + 1] + (segment[after + 1] - segment[before + 1]) * (index - segment[before]) / (segment[after] - segment[before]);
      }
    }
    return null;
  }
  function paintMarkers() {
    markerSvg.replaceChildren(); filterSvg.replaceChildren(); markerDetails.clear(); markers = [];
    if (!active || !geometry || !context || filtering) { syncFilterLocation(); return; }
    const geo = geometry, namespace = "http://www.w3.org/2000/svg";
    const node = (tag, attrs, parent) => {
      const element = document.createElementNS(namespace, tag);
      for (const [key, value] of Object.entries(attrs || {})) element.setAttribute(key, value);
      parent.append(element); return element;
    };
    markerSvg.setAttribute("viewBox", `0 0 ${geo.width} ${geo.height}`);
    filterSvg.setAttribute("viewBox", `0 0 ${geo.width} ${geo.height}`);
    const clipId = `${root.id}-comparison-marker-clip`;
    const clip = node("clipPath", { id: clipId }, node("defs", {}, markerSvg));
    node("rect", { x: geo.left - 4, y: geo.top, width: geo.right - geo.left + 8, height: geo.bottom - geo.top }, clip);
    const layer = node("g", { "data-comparison-marker-shapes": "" }, node("g", { "clip-path": `url(#${clipId})` }, markerSvg));
    const rootLayer = node("g", { "aria-label": "代表指数名称与竖线底部标识" }, markerSvg);
    const referenceLabels = [];
    const slotWidth = (geo.right - geo.left) / Math.max(1, context.timeline.length);
    const dateSlotWidth = (geo.right - geo.left) / new Set(context.timeline.map(at => at.slice(0, 10))).size;
    for (const marker of getMarkers(context, highlighted, informationKey === highlighted ? informationData : null)) {
      if (!Number.isInteger(marker.index) || marker.index < 0 || marker.index >= context.timeline.length) continue;
      const options = { x: geo.x(marker.index), y: geo.top + 7, top: geo.top, bottom: geo.bottom, panelBottom: geo.bottom,
        labelLeft: geo.left + 2, labelRight: geo.right - 2, slotWidth: marker.at ? slotWidth : dateSlotWidth };
      const shape = getMarkerShape ? getMarkerShape(marker, options) : { tag: "line", attrs: { x1: options.x, x2: options.x,
        y1: geo.top, y2: geo.bottom, stroke: marker.color || "#91a1b8", "stroke-width": 1.25, "stroke-dasharray": "6,4" } };
      if (!shape) continue;
      const element = node(shape.tag, { ...shape.attrs, "data-comparison-marker-kind": marker.kind,
        "data-comparison-marker-at": marker.at || marker.date, "data-event-style": marker.style }, layer);
      node("title", {}, element).textContent = marker.title;
      if (shape.rootMark) node(shape.rootMark.tag, { ...shape.rootMark.attrs, "data-reference-root-date": marker.date }, rootLayer).textContent = shape.rootMark.text;
      if (shape.labelMark) referenceLabels.push({ date: marker.date, label: shape.labelMark });
      if (marker.kind === "stockEvent" && marker.events.length > 1) node("text", { x: options.x + 7,
        y: marker.up ? geo.bottom - 10 : geo.top + 16, fill: marker.color, "font-size": 10 }, layer).textContent = marker.events.length;
      markers.push(marker);
      const key = marker.at || marker.date;
      if (!markerDetails.has(key)) markerDetails.set(key, []);
      if (!markerDetails.get(key).includes(marker.title)) markerDetails.get(key).push(marker.title);
    }
    const placedReferenceLabels = referenceLabels.length ? window.KlineIndicators.layoutReferenceLabels(referenceLabels.map(entry => entry.label)) : [];
    for (let index = 0; index < referenceLabels.length; index++) {
      const { date } = referenceLabels[index], label = placedReferenceLabels[index];
      node(label.tag, { ...label.attrs, "data-reference-label-date": date }, rootLayer).textContent = label.text;
    }
    const baselineIndex = !rolling() && anchorAt ? context.timeline.indexOf(anchorAt) : -1;
    if (baselineIndex >= 0) {
      const x = geo.x(baselineIndex), label = "0轴 " + anchorAt.slice(0, 10);
      const line = node("line", { x1: x, x2: x, y1: geo.top, y2: geo.bottom, stroke: "#d7e3f4", "stroke-width": 1.5,
        "vector-effect": "non-scaling-stroke", "data-comparison-baseline-line": "", "data-baseline-at": anchorAt }, layer);
      node("title", {}, line).textContent = "0轴 " + anchorAt + " 收盘为0%，可左右拖拽改日期";
      node("text", { x: Math.max(geo.left + 4, Math.min(x + 6, geo.right - 84)), y: geo.top + 14, fill: "#d7e3f4", "font-size": 11,
        "font-weight": 600, stroke: "var(--panel)", "stroke-width": 3, "paint-order": "stroke", "data-comparison-baseline-label": "" }, layer).textContent = label;
    }
    const filterClipId = `${root.id}-comparison-filter-clip`;
    const filterClip = node("clipPath", { id: filterClipId }, node("defs", {}, filterSvg));
    node("rect", { x: geo.left - 4, y: geo.top, width: geo.right - geo.left + 8, height: geo.bottom - geo.top }, filterClip);
    paintFilterRange(node, node("g", { "data-comparison-filter-shapes": "" }, node("g", { "clip-path": `url(#${filterClipId})` }, filterSvg)), geo);
    root.dataset.markers = markers.length;
    syncFilterLocation();
  }
  function paintFilterRange(node, parent, geo) {
    const range = getFilterRange(), timeline = context.timeline;
    if (!range || !timeline.length) return;
    const first = timeline[0].slice(0, 10), last = timeline.at(-1).slice(0, 10);
    const firstStart = context.cycles?.[timeline[0]]?.labelStart?.slice(0, 10) || context.periodStarts?.[first] || first;
    const layer = node("g", { "data-comparison-filter-range": "", "pointer-events": "none", "aria-label": "对象过滤日期范围" }, parent);
    for (const [boundary, label, color, row] of [["start", "过滤起", "#69d5e5", 0], ["end", "过滤止", "#ffd166", 1]]) {
      const date = range[boundary], anchorDate = (boundary === "start" ? range.actualStart : range.actualEnd) || date;
      if (anchorDate < firstStart || anchorDate > last) continue;
      const contains = at => {
        const day = at.slice(0, 10), start = context.cycles?.[at]?.labelStart?.slice(0, 10) || context.periodStarts?.[day] || day;
        return start <= anchorDate && anchorDate <= day;
      };
      let index = boundary === "start" ? timeline.findIndex(contains) : timeline.findLastIndex(contains);
      if (index < 0) index = boundary === "start" ? timeline.findIndex(at => at.slice(0, 10) >= anchorDate) : timeline.findLastIndex(at => at.slice(0, 10) <= anchorDate);
      if (index < 0) continue;
      const x = geo.x(index), text = label + " " + date;
      const line = node("line", { x1: x, x2: x, y1: geo.top, y2: geo.bottom, stroke: color,
        "stroke-width": boundary === "start" ? 3 : 2, "stroke-dasharray": "8,5", "vector-effect": "non-scaling-stroke",
        "data-comparison-filter-boundary": boundary, "data-filter-date": date, "data-filter-at": timeline[index] }, layer);
      node("title", {}, line).textContent = "对象" + text + " · 当前图表位置 " + timeline[index];
      const labelWidth = [...text].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 11 : 6), 0);
      node("text", { x: Math.max(geo.left + 4, Math.min(x + 6, geo.right - labelWidth - 4)), y: geo.top + 14 + row * 16,
        fill: color, "font-size": 11, "font-weight": 600, stroke: "var(--panel)", "stroke-width": 3, "paint-order": "stroke",
        "data-comparison-filter-label": boundary }, layer).textContent = text;
    }
  }
  function filterWindow() {
    const range = getFilterRange();
    if (!range || !context) return null;
    const dates = context.dates || [...new Set((context.fullTimeline || context.timeline).map(at => at.slice(0, 10)))];
    const start = range.actualStart || range.start, end = range.actualEnd || range.end;
    let low = 0, high = dates.length;
    while (low < high) { const middle = (low + high) >> 1; if (dates[middle].slice(0, 10) < start) low = middle + 1; else high = middle; }
    const first = low;
    low = 0; high = dates.length;
    while (low < high) { const middle = (low + high) >> 1; if ((context.cycles?.[dates[middle]]?.labelStart || context.periodStarts?.[dates[middle]] || dates[middle]).slice(0, 10) <= end) low = middle + 1; else high = middle; }
    return first < low ? { start: first, count: low - first } : null;
  }
  function syncBasket() {
    const btn = el("import-basket");
    if (!btn) return;
    const count = getBasketCount?.() || 0;
    btn.disabled = count === 0;
    btn.textContent = count > 0 ? `+ 导入标的篮子 (${count})` : "+ 导入标的篮子";
  }
  el("open-filter")?.addEventListener("click", () => root.querySelector("[data-comparison-filter]")?.click());
  el("import-basket")?.addEventListener("click", () => { onImportBasket?.(); syncBasket(); });
  syncBasket();
  function syncFilterLocation() {
    const range = getFilterRange(); el("filter-location").hidden = !range;
    const summaryEl = el("v3-filter-summary");
    if (summaryEl) {
      summaryEl.textContent = !range ? "过滤条件：未启用（点击右侧按钮设置区间与幅度门槛）"
        : `已应用固定过滤：${range.start || "—"} — ${range.end || "—"}${filtering ? " · 筛选中…" : ""}`;
    }
    if (!range) return;
    const target = filterWindow(), updating = filtering || getControls().loading || stale || !geometry;
    const visible = [...filterSvg.querySelectorAll("[data-comparison-filter-boundary]")].map(line => line.dataset.comparisonFilterBoundary);
    el("filter-visibility").textContent = updating ? "正在更新过滤竖线…" : !target ? "过滤区间不在已加载行情内，无法显示竖线。"
      : [visible.includes("start") ? "青色起点竖线已显示" : "过滤起点在当前窗口外", visible.includes("end") ? "黄色终点竖线已显示" : "过滤终点在当前窗口外"].join(" · ");
    el("filter-locate").disabled = Boolean(updating || !target || !context?.timeline?.length || !onChartWindowChange);
  }
  function transformMarkerLayers(transform = null) {
    for (const layer of [markerSvg.querySelector("[data-comparison-marker-shapes]"), filterSvg.querySelector("[data-comparison-filter-shapes]")]) {
      if (transform === null) layer?.removeAttribute("transform"); else layer?.setAttribute("transform", transform);
    }
  }
  function paintFocus() {
    comparisonStatistics.cursor(cursorIndex, cursorPinned);
    syncDetails();
    if (!active || !geometry || focusFrame !== null) return;
    focusFrame = requestAnimationFrame(() => {
      focusFrame = null;
      if (!active || !geometry) return;
      const geo = geometry, drawing = configure(focusCanvas, geo.width, geo.height);
      if (!drawing) return;
      const curve = exactKey === highlighted ? exact : curves.get(highlighted);
      if (drag?.active || zoom) {
        const scale = zoom ? zoom.count / zoom.nextCount : 1;
        const shift = zoom ? (zoom.start - zoom.nextStart) * (geo.right - geo.left) / zoom.nextCount : (drag.start - drag.nextStart) * drag.pixelsPerUnit;
        const dx = geo.left * (1 - scale) + shift;
        drawing.drawImage(baseCanvas, 0, 0, geo.width, geo.height);
        drawing.clearRect(geo.left, geo.top, geo.right - geo.left, geo.bottom - geo.top);
        drawing.save(); drawing.beginPath(); drawing.rect(geo.left, geo.top, geo.right - geo.left, geo.bottom - geo.top); drawing.clip();
        const ratio = baseCanvas.width / geo.width;
        drawing.drawImage(baseCanvas, geo.left * ratio, geo.top * ratio, (geo.right - geo.left) * ratio, (geo.bottom - geo.top) * ratio,
          geo.left + shift, geo.top, (geo.right - geo.left) * scale, geo.bottom - geo.top);
        drawing.translate(dx, 0); drawing.scale(scale, 1);
        if (curve) drawCurve(drawing, curve, geo, 1, 2.5, []);
        drawing.restore();
        transformMarkerLayers(`translate(${dx} 0) scale(${scale} 1)`);
        const anchorNote = anchorAt ? "0轴日期保持不变" : "统一0%起点";
        el("cursor").textContent = zoom?.kind === "pan" ? `横移预览：${zoom.nextStart - zoom.start}个观察${context.period === "week" || context.period === "month" ? "周期" : "日"}，滚轮停止后更新日期窗口…` : zoom ? `缩放预览：${zoom.nextCount}个观察${context.period === "week" || context.period === "month" ? "周期" : "日"}，结束后更新数据和${anchorNote}…` : drag.nextStart === drag.start ? "已到行情边界。" : `松开后更新日期窗口${anchorAt ? "，0轴日期保持不变" : "和统一0%起点"}…`;
        el("marker-reading").textContent = "";
        syncInformation();
        return;
      }
      if (curve) drawCurve(drawing, curve, geo, 1, 2.5, []);
      el("cursor").textContent = "";
      el("marker-reading").textContent = "";
      if (cursorIndex === null || !context) { syncInformation(); return; }
      drawing.strokeStyle = "#dce8f6"; drawing.lineWidth = 1; drawing.setLineDash([3, 3]); drawing.beginPath(); drawing.moveTo(geo.x(cursorIndex), geo.top); drawing.lineTo(geo.x(cursorIndex), geo.bottom); drawing.stroke(); drawing.setLineDash([]);
      const stock = scope.find(row => row.key === highlighted);
      const value = exactKey === highlighted ? pointValue(exact, cursorIndex) : null;
      el("cursor").textContent = context.timeline[cursorIndex] + (stock ? ` · ${stock.name} · ${exactKey !== highlighted ? focusError || "正在加载精确数据…" : value === null ? "该时点无行情" : signed(value)}` : " · 点击左侧股票查看精确数值");
      const at = context.timeline[cursorIndex];
      el("marker-reading").textContent = [...(markerDetails.get(at.slice(0, 10)) || []), ...(markerDetails.get(at) || [])].join("；");
      syncInformation();
    });
  }
  function pointerIndex(event) {
    if (!geometry || !context) return null;
    const bounds = focusCanvas.getBoundingClientRect(), x = (event.clientX - bounds.left) / bounds.width * geometry.width;
    return geometry.indexAt(x);
  }
  function syncWindowControls() {
    syncCurveControls();
    const range = getChartWindow(), controls = getControls(), unit = controls.unit || (context?.period === "cycle" ? "段" : context?.period === "week" ? "周" : context?.period === "month" ? "月" : "天");
    const nextControlsKey = JSON.stringify([controls.periods, controls.presets]);
    if (nextControlsKey !== controlsKey) {
      controlsKey = nextControlsKey;
      el("periods").innerHTML = Object.entries(controls.periods || {}).map(([period, label]) => `<button type="button" class="btn" data-comparison-period="${esc(period)}" aria-pressed="false">${esc(label)}</button>`).join("");
      el("presets").innerHTML = (controls.presets || []).map(preset => `<button type="button" class="btn" data-comparison-days="${preset.count}" title="${esc(preset.title)}" aria-pressed="false">${esc(preset.label)}</button>`).join("");
    }
    for (const button of el("periods").querySelectorAll("button")) {
      const selected = button.dataset.comparisonPeriod === controls.period;
      button.setAttribute("aria-pressed", String(selected)); button.tabIndex = selected ? 0 : -1; button.disabled = !onPeriodChange || controls.synthetic && /^\d+$/.test(button.dataset.comparisonPeriod);
      if (button.disabled && controls.synthetic) button.title = "行业合成指数以已收盘日线计算，不支持分钟周期。";
    }
    for (const button of el("presets").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.comparisonDays) === range?.count));
      button.disabled = !range || controls.loading || !onPresetChange;
    }
    el("dates").textContent = range?.start ? `当前窗口：${range.labelStart || range.start} — ${range.end} · ${range.count}${unit === "天" ? "个交易日" : unit}` : "当前窗口暂无行情";
    el("slider").max = Math.max(0, (range?.total || 0) - (range?.count || 0));
    el("slider").value = range?.startIndex || 0;
    el("slider").disabled = !range || controls.loading || range.count >= range.total;
    el("slider").setAttribute("aria-valuetext", el("dates").textContent);
    const timelineDraggable = Boolean(range && !controls.loading && range.total > range.count);
    timeAxisSummaryTrack.tabIndex = timelineDraggable ? 0 : -1;
    timeAxisSummaryTrack.classList.toggle("is-draggable", timelineDraggable);
    timeAxisSummaryTrack.setAttribute("aria-disabled", String(!timelineDraggable));
    timeAxisSummaryTrack.setAttribute("aria-valuemin", "0");
    timeAxisSummaryTrack.setAttribute("aria-valuemax", String(Math.max(0, (range?.total || 0) - (range?.count || 0))));
    timeAxisSummaryTrack.setAttribute("aria-valuenow", String(range?.startIndex || 0));
    timeAxisSummaryTrack.setAttribute("aria-valuetext", range ? el("dates").textContent : "当前窗口暂无行情");
    el("time-axis-drag").textContent = !range ? "等待行情" : timelineDraggable ? "拖动平移" : "全区间";
    el("first-date").textContent = controls.firstDate || ""; el("last-date").textContent = controls.lastDate || "";
    el("earliest").disabled = el("backward").disabled = !range || controls.loading || range.startIndex === 0;
    el("forward").disabled = !range || controls.loading || range.startIndex + range.count >= range.total;
    el("backward").title = `前移10${unit}`; el("forward").title = `后移10${unit}`;
    root.querySelector('[data-comparison-zoom="in"]').disabled = !range || controls.loading || !context?.timeline?.length || range.count <= 1;
    root.querySelector('[data-comparison-zoom="out"]').disabled = !range || controls.loading || !context?.timeline?.length || range.count >= range.total;
    el("reset").disabled = !range || controls.loading || !context?.timeline?.length || range.count >= range.total;
    el("window").textContent = range ? `视窗 ${range.count} / ${range.total}${unit}` : "";
    const baselineInput = el("baseline-date");
    if (baselineInput && ownerDocument.activeElement !== baselineInput) baselineInput.value = baselineDate;
    el("baseline-clear").disabled = !baselineDate;
    el("baseline-locate").disabled = !baselineDate || !baselineWindow() || !onChartWindowChange || Boolean(controls.loading);
    el("latest").disabled = !range || controls.loading || range.startIndex + range.count >= range.total;
    el("markers").disabled = !onOpenMarkers;
    el("information").disabled = !onOpenInformation;
    for (const button of root.querySelectorAll("[data-comparison-marker-toggle]")) { button.setAttribute("aria-pressed", String(Boolean(controls.markerVisibility?.[button.dataset.comparisonMarkerToggle]))); button.disabled = !onMarkerToggle; }
    syncFilterLocation();
  }
  function changeWindow(start, count) {
    const range = getChartWindow();
    if (!range || getControls().loading || !onChartWindowChange) return;
    count = Math.max(1, Math.min(range.total, Math.round(count)));
    start = Math.max(0, Math.min(range.total - count, Math.round(start)));
    if (start === range.startIndex && count === range.count) return;
    onChartWindowChange(start, count);
    cursorPinned = false;
    contextChanged();
  }
  function zoomWindow(factor) {
    endDrag(null, false);
    const range = zoom ? { startIndex: zoom.nextStart, count: zoom.nextCount, total: zoom.total } : getChartWindow();
    endZoom(false); if (!range) return;
    const count = Math.max(1, Math.round(range.count / factor));
    changeWindow(range.startIndex + range.count - count, count);
  }
  function zoomAnchor(clientX) {
    if (!geometry) return null;
    const bounds = focusCanvas.getBoundingClientRect();
    if (!bounds.width) return null;
    const x = (clientX - bounds.left) * geometry.width / bounds.width;
    return geometry.fractionAt(x);
  }
  function startZoom(kind, anchor) {
    const range = getChartWindow();
    if (!active || getControls().loading || !geometry || !context?.timeline?.length || !range || range.total <= 1 || !onChartWindowChange) return false;
    endDrag(null, false); endZoom(false);
    zoom = { kind, anchor, point: range.startIndex + anchor * range.count, start: range.startIndex,
      count: range.count, total: range.total, floatingCount: range.count, nextStart: range.startIndex, nextCount: range.count, panPixels: 0 };
    cursorIndex = null; cursorPinned = false; baseCanvas.style.visibility = "hidden"; focusCanvas.classList.add("zooming");
    return true;
  }
  function updateZoom(count, anchor = zoom?.anchor) {
    if (!zoom) return;
    zoom.floatingCount = Math.max(1, Math.min(zoom.total, count));
    zoom.nextCount = Math.round(zoom.floatingCount);
    zoom.nextStart = Math.max(0, Math.min(zoom.total - zoom.nextCount, Math.round(zoom.point - anchor * zoom.nextCount)));
    paintFocus();
  }
  function endZoom(commit = true) {
    clearTimeout(zoomTimer); zoomTimer = null;
    if (!zoom) return;
    const ended = zoom; zoom = null;
    if (ended.kind === "pinch") suppressClick = true;
    baseCanvas.style.visibility = ""; focusCanvas.classList.remove("zooming");
    transformMarkerLayers();
    paintFocus();
    if (commit) changeWindow(ended.nextStart, ended.nextCount);
  }
  function resetWindow() {
    endZoom(false); endDrag(null, false);
    const range = getChartWindow(); if (range) changeWindow(0, range.total);
  }
  focusCanvas.addEventListener("wheel", event => {
    if (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && zoom?.kind !== "pinch") {
      const delta = event.deltaY || event.deltaX, range = getChartWindow();
      const anchor = zoomAnchor(event.clientX);
      if (!delta || !range || range.count >= range.total || anchor === null) return;
      if (zoom?.kind !== "pan" && !startZoom("pan", anchor)) return;
      event.preventDefault(); event.stopPropagation();
      zoom.panPixels += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? geometry.width : 1);
      const steps = Math.trunc(zoom.panPixels / 40); zoom.panPixels -= steps * 40;
      zoom.nextStart = Math.max(0, Math.min(zoom.total - zoom.count, zoom.nextStart + steps));
      paintFocus(); clearTimeout(zoomTimer); zoomTimer = setTimeout(() => endZoom(), 180);
      return;
    }
    if (!event.ctrlKey || !event.deltaY || event.altKey || event.metaKey || event.shiftKey || zoom?.kind === "pinch") return;
    const anchor = zoomAnchor(event.clientX); if (anchor === null) return;
    if (zoom?.kind === "pan") endZoom(false);
    if (!zoom && !startZoom("wheel", anchor)) return;
    event.preventDefault(); event.stopPropagation();
    if (Math.abs(anchor - zoom.anchor) > .001) { zoom.point = zoom.nextStart + anchor * zoom.nextCount; zoom.anchor = anchor; }
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? geometry.height : 1);
    updateZoom(zoom.floatingCount * Math.exp(Math.max(-.6, Math.min(.6, pixels / 320))));
    clearTimeout(zoomTimer); zoomTimer = setTimeout(() => endZoom(), 180);
  }, { passive: false });
  function pinchTouches(event) {
    return zoom?.kind === "pinch" ? zoom.ids.map(id => [...event.touches].find(touch => touch.identifier === id)) : [];
  }
  focusCanvas.addEventListener("touchstart", event => {
    if (event.touches.length !== 2 || touchBlocked || zoom?.kind === "pinch") return;
    const [first, second] = event.touches, distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
    const anchor = zoomAnchor((first.clientX + second.clientX) / 2);
    if (distance < 10 || anchor === null || !startZoom("pinch", anchor)) return;
    event.preventDefault(); touchBlocked = true;
    zoom.ids = [first.identifier, second.identifier]; zoom.distance = distance;
    paintFocus();
  }, { passive: false });
  focusCanvas.addEventListener("touchmove", event => {
    if (zoom?.kind !== "pinch") return;
    const [first, second] = pinchTouches(event); if (!first || !second) return;
    event.preventDefault();
    const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
    if (distance < 1) return;
    const anchor = zoomAnchor((first.clientX + second.clientX) / 2);
    updateZoom(zoom.count * zoom.distance / distance, anchor ?? zoom.anchor);
  }, { passive: false });
  focusCanvas.addEventListener("touchend", event => {
    if (zoom?.kind === "pinch" && pinchTouches(event).some(touch => !touch)) endZoom();
    if (!event.touches.length) touchBlocked = false;
  });
  focusCanvas.addEventListener("touchcancel", event => { endZoom(false); touchBlocked = Boolean(event.touches.length); });
  function endDrag(event, commit = true) {
    if (!drag || event && event.pointerId !== drag.id) return;
    const ended = drag; drag = null;
    if (ended.active) suppressClick = true;
    baseCanvas.style.visibility = ""; focusCanvas.classList.remove("dragging");
    transformMarkerLayers();
    if (focusCanvas.hasPointerCapture?.(ended.id)) focusCanvas.releasePointerCapture(ended.id);
    paintFocus();
    if (commit && ended.active) changeWindow(ended.nextStart, ended.count);
  }
  let baselineDrag = null;
  function baselinePointerX(event) {
    if (!geometry) return null;
    const bounds = focusCanvas.getBoundingClientRect();
    return (event.clientX - bounds.left) / Math.max(1, bounds.width) * geometry.width;
  }
  function nearBaseline(event) {
    if (rolling()) return false;
    if (!anchorAt || !geometry || !context) return false;
    const index = context.timeline.indexOf(anchorAt);
    if (index < 0) return false;
    const pointer = baselinePointerX(event);
    return pointer !== null && Math.abs(pointer - geometry.x(index)) <= 10;
  }
  function moveBaselineLine(index) {
    const line = markerSvg.querySelector("[data-comparison-baseline-line]"), label = markerSvg.querySelector("[data-comparison-baseline-label]");
    if (!line || !geometry || !context?.timeline[index]) return;
    const x = geometry.x(index), at = context.timeline[index];
    line.setAttribute("x1", x); line.setAttribute("x2", x); line.dataset.baselineAt = at;
    if (label) { label.setAttribute("x", Math.max(geometry.left + 4, Math.min(x + 6, geometry.right - 84))); label.textContent = "0轴 " + at.slice(0, 10); }
    el("cursor").textContent = "拖拽0轴到 " + at.slice(0, 10);
  }
  function endBaselineDrag(event, commit = true) {
    if (!baselineDrag || event && (event.pointerId ?? 0) !== baselineDrag.id) return;
    const next = baselineDrag;
    baselineDrag = null;
    focusCanvas.classList.remove("dragging-baseline");
    if (Number.isInteger(event?.pointerId) && focusCanvas.hasPointerCapture?.(event.pointerId)) focusCanvas.releasePointerCapture(event.pointerId);
    const at = context?.timeline?.[next.index];
    if (commit && next.moved && at) { suppressClick = true; applyBaseline(at.slice(0, 10), true); }
    else paintMarkers();
  }
  focusCanvas.addEventListener("pointerdown", event => {
    if (touchBlocked || getControls().loading) return;
    if (zoom) { endZoom(); return; }
    if (event.button !== 0 || event.isPrimary === false || !geometry || pointerIndex(event) === null) return;
    if (nearBaseline(event)) {
      event.preventDefault();
      baselineDrag = { id: event.pointerId ?? 0, index: context.timeline.indexOf(anchorAt), moved: false };
      if (Number.isInteger(event.pointerId)) { try { focusCanvas.setPointerCapture(event.pointerId); } catch { /* Capture is optional. */ } }
      focusCanvas.classList.add("dragging-baseline");
      return;
    }
    if (!onChartWindowChange) return;
    const range = getChartWindow();
    if (!range || !context?.timeline?.length) return;
    suppressClick = false; focusCanvas.focus({ preventScroll: true });
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: range.startIndex, nextStart: range.startIndex,
      count: range.count, total: range.total, active: false,
      pixelsPerUnit: (geometry.right - geometry.left) / range.count,
      scale: geometry.width / focusCanvas.getBoundingClientRect().width };
  });
  focusCanvas.addEventListener("pointermove", event => {
    if (zoom || touchBlocked) return;
    if (baselineDrag && (event.pointerId ?? 0) === baselineDrag.id) {
      const index = pointerIndex(event);
      if (index === null || index === baselineDrag.index) return;
      baselineDrag.index = index; baselineDrag.moved = true;
      event.preventDefault();
      moveBaselineLine(index);
      return;
    }
    focusCanvas.classList.toggle("near-baseline", !drag && nearBaseline(event));
    if (drag && drag.id === event.pointerId) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) { endDrag(event, false); return; }
        if (Math.abs(dx) < 6) return;
        drag.active = true; focusCanvas.setPointerCapture?.(drag.id); focusCanvas.classList.add("dragging");
        cursorPinned = false;
        baseCanvas.style.visibility = "hidden";
      }
      event.preventDefault();
      drag.nextStart = Math.max(0, Math.min(drag.total - drag.count, Math.round(drag.start - dx * drag.scale / drag.pixelsPerUnit)));
      paintFocus(); return;
    }
    if (!cursorPinned) { cursorIndex = pointerIndex(event); paintFocus(); }
  });
  focusCanvas.addEventListener("pointerup", event => { if (baselineDrag) endBaselineDrag(event); else endDrag(event); });
  for (const type of ["pointercancel", "lostpointercapture"]) focusCanvas.addEventListener(type, event => { if (baselineDrag) endBaselineDrag(event, false); else endDrag(event, false); });
  focusCanvas.addEventListener("pointerleave", event => { if (!drag?.active) { endDrag(event, false); if (!cursorPinned) cursorIndex = null; paintFocus(); } });
  focusCanvas.addEventListener("click", event => {
    if (suppressClick || touchBlocked || zoom) { suppressClick = false; return; }
    const index = pointerIndex(event); if (index === null) return;
    const bounds = focusCanvas.getBoundingClientRect(), y = (event.clientY - bounds.top) / bounds.height * geometry.height;
    const x = (event.clientX - bounds.left) / bounds.width * geometry.width;
    const stockEvent = markers.find(marker => marker.kind === "stockEvent" && Math.abs(geometry.x(marker.index) - x) <= 10
      && (marker.style === "line" || Math.abs((marker.up ? geometry.bottom - 12 : geometry.top + 12) - y) <= 12));
    if (stockEvent) { cursorIndex = stockEvent.index; cursorPinned = true; paintFocus(); onEventMarker?.(stockEvent); return; }
    let closest = null, distance = 14;
    for (const curve of curves.values()) {
      const value = pointValue(curve, index, true); if (value === null) continue;
      const delta = Math.abs(geometry.y(value) - y);
      if (delta < distance) { closest = curve.key; distance = delta; }
    }
    if (closest) highlight(closest);
    cursorIndex = index; cursorPinned = true; paintFocus();
  });
  focusCanvas.addEventListener("keydown", event => {
    if (!context || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "+", "=", "-", "Escape"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === "Escape") { cursorPinned = false; cursorIndex = null; paintFocus(); return; }
    if (["ArrowUp", "ArrowDown", "+", "=", "-"].includes(event.key)) { zoomWindow(["ArrowUp", "+", "="].includes(event.key) ? 1.5 : 1 / 1.5); return; }
    endZoom();
    if (event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      endDrag(null, false);
      const range = getChartWindow(); if (range) changeWindow(range.startIndex + Math.max(1, Math.round(range.count * .1)) * (event.key === "ArrowLeft" ? -1 : 1), range.count);
      return;
    }
    cursorIndex = event.key === "Home" ? 0 : event.key === "End" ? context.timeline.length - 1
      : Math.max(0, Math.min(context.timeline.length - 1, (cursorIndex ?? 0) + (event.key === "ArrowLeft" ? -1 : 1)));
    cursorPinned = true;
    paintFocus();
  });
  el("rows").addEventListener("click", event => {
    const key = event.target.closest("[data-comparison-row]")?.dataset.comparisonRow;
    if (key) highlight(key);
  });
  el("rows").addEventListener("keydown", event => {
    if (!["Enter", " "].includes(event.key) || !event.target.matches("[data-comparison-row]")) return;
    event.preventDefault(); const key = event.target.dataset.comparisonRow; highlight(key);
    el("rows").querySelector(`[data-comparison-row="${key}"]`)?.focus({ preventScroll: true });
  });
  el("search").addEventListener("input", () => { page = 0; renderRows(); });
  el("prev").addEventListener("click", () => { page--; renderRows(); });
  el("next").addEventListener("click", () => { page++; renderRows(); });
  el("refresh").addEventListener("click", refresh);
  el("adjust").addEventListener("click", () => onAdjustWindow());
  async function choosePeriod(period, keepFocus) {
    if (!onPeriodChange) return;
    endZoom(false); endDrag(null, false);
    const origin = document.activeElement;
    try {
      const result = onPeriodChange(period); syncWindowControls(); syncInformation(); await result;
    } catch (error) { el("status").textContent = error.message; }
    if (!active) return;
    syncWindowControls(); syncInformation();
    if (keepFocus && getControls().period === period && (document.activeElement === origin || document.activeElement === document.body)) {
      el("periods").querySelector(`[data-comparison-period="${period}"]`)?.focus({ preventScroll: true });
    }
  }
  el("periods").addEventListener("click", event => { const button = event.target.closest("[data-comparison-period]"); if (button) choosePeriod(button.dataset.comparisonPeriod, event.detail === 0); });
  el("periods").addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
    const buttons = [...el("periods").querySelectorAll("button")], current = buttons.indexOf(event.target);
    if (current < 0) return;
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : event.key === "ArrowLeft" ? (current + buttons.length - 1) % buttons.length : event.key === "ArrowRight" ? (current + 1) % buttons.length : null;
    if (index === null) return;
    event.preventDefault(); event.stopPropagation(); choosePeriod(buttons[index].dataset.comparisonPeriod, true);
  });
  el("presets").addEventListener("click", event => {
    const button = event.target.closest("[data-comparison-days]"); if (!button || getControls().loading) return;
    endZoom(false); endDrag(null, false);
    onPresetChange?.(Number(button.dataset.comparisonDays)); contextChanged();
  });
  function moveWindow(start) { endZoom(false); endDrag(null, false); const range = getChartWindow(); if (range) changeWindow(start, range.count); }
  el("slider").addEventListener("input", () => moveWindow(Number(el("slider").value)));
  function timelineTarget() {
    const range = getChartWindow();
    if (!range || getControls().loading || range.total <= range.count) return null;
    const width = timeAxisSummaryTrack.getBoundingClientRect().width || 1;
    return { range, width, next: Math.max(0, Math.min(range.total - range.count,
      timeAxisDrag.start + Math.round(-(timeAxisDrag.currentX - timeAxisDrag.startX) / width * range.count))) };
  }
  function finishTimelineDrag(commit) {
    if (!timeAxisDrag) return;
    const drag = timeAxisDrag; timeAxisDrag = null;
    timeAxisSummaryTrack.classList.remove("is-dragging");
    const range = getChartWindow();
    el("time-axis-drag").textContent = range && range.total > range.count ? "拖动平移" : "全区间";
    if (commit && drag.moved) moveWindow(drag.next);
    timeAxisSummaryTrack.focus({ preventScroll: true });
  }
  timeAxisSummaryTrack.addEventListener("pointerdown", event => {
    if (event.button !== 0 || timeAxisSummaryTrack.getAttribute("aria-disabled") === "true") return;
    const range = getChartWindow();
    if (!range) return;
    timeAxisDrag = { pointerId: event.pointerId ?? 0, startX: event.clientX, currentX: event.clientX,
      start: range.startIndex || 0, next: range.startIndex || 0, moved: false };
    timeAxisSummaryTrack.classList.add("is-dragging");
    if (event.pointerId !== undefined) timeAxisSummaryTrack.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  timeAxisSummaryTrack.addEventListener("pointermove", event => {
    if (!timeAxisDrag || (event.pointerId ?? 0) !== timeAxisDrag.pointerId) return;
    timeAxisDrag.currentX = event.clientX;
    timeAxisDrag.moved = Math.abs(event.clientX - timeAxisDrag.startX) >= 3;
    const target = timelineTarget();
    if (!target) return;
    timeAxisDrag.next = target.next;
    const shift = target.next - timeAxisDrag.start;
    el("time-axis-drag").textContent = shift ? `松开后${shift > 0 ? "后移" : "前移"} ${Math.abs(shift)} 个时点` : "拖动平移";
  });
  timeAxisSummaryTrack.addEventListener("pointerup", event => {
    if (!timeAxisDrag || (event.pointerId ?? 0) !== timeAxisDrag.pointerId) return;
    finishTimelineDrag(true);
  });
  timeAxisSummaryTrack.addEventListener("pointercancel", () => finishTimelineDrag(false));
  timeAxisSummaryTrack.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const range = getChartWindow();
    if (!range || timeAxisSummaryTrack.getAttribute("aria-disabled") === "true") return;
    event.preventDefault(); event.stopPropagation();
    const step = Math.max(1, Math.round(range.count * .1));
    moveWindow(event.key === "Home" ? 0 : event.key === "End" ? range.total - range.count
      : (range.startIndex || 0) + (event.key === "ArrowLeft" ? -step : step));
  });
  el("earliest").addEventListener("click", () => moveWindow(0));
  el("backward").addEventListener("click", () => moveWindow((getChartWindow()?.startIndex || 0) - 10));
  el("forward").addEventListener("click", () => moveWindow((getChartWindow()?.startIndex || 0) + 10));
  root.querySelectorAll("[data-comparison-zoom]").forEach(button => button.addEventListener("click", () => zoomWindow(button.dataset.comparisonZoom === "in" ? 1.5 : 1 / 1.5)));
  el("reset").addEventListener("click", resetWindow);
  el("filter-locate").addEventListener("click", () => {
    const target = filterWindow(); if (!target || el("filter-locate").disabled) return;
    endZoom(false); endDrag(null, false); changeWindow(target.start, target.count); focusCanvas.focus({ preventScroll: true });
  });
  function applyBaseline(value, notify) {
    const next = value || "";
    if (next && !calendarDate(next)) return false;
    el("baseline-date").value = next;
    if (next === baselineDate) return true;
    baselineDate = next;
    if (notify) onBaselineChange?.(baselineDate);
    contextChanged();
    return true;
  }
  el("baseline-date").addEventListener("change", () => {
    if (!applyBaseline(el("baseline-date").value, true)) {
      el("baseline-date").value = baselineDate;
      el("baseline").textContent = "0轴日期无效，已保留上次设置。";
    }
  });
  el("baseline-clear").addEventListener("click", () => applyBaseline("", true));
  el("baseline-locate").addEventListener("click", () => {
    const target = baselineWindow(); if (!target || el("baseline-locate").disabled) return;
    endZoom(false); endDrag(null, false); changeWindow(target.start, target.count); focusCanvas.focus({ preventScroll: true });
  });
  focusCanvas.addEventListener("dblclick", event => { if (active && event.button === 0) { event.preventDefault(); toggleFullscreen(); } });
  el("latest").addEventListener("click", () => { endZoom(); endDrag(null, false); const range = getChartWindow(); if (range) changeWindow(range.total - range.count, range.count); });
  el("markers").addEventListener("click", () => onOpenMarkers?.());
  el("list").addEventListener("click", () => onOpenNavigation?.());
  el("information").addEventListener("click", () => { if (ownerDocument.fullscreenElement === root.querySelector(".comparison-panel")) information.scrollIntoView({ block: "nearest" }); else onOpenInformation?.(); });
  for (const button of root.querySelectorAll("[data-comparison-clear-selection]")) button.addEventListener("click", () => highlight(null));
  el("legend").addEventListener("click", event => { const key = event.target.closest("[data-comparison-key]")?.dataset.comparisonKey; if (key) highlight(key); });
  el("legend-toggle").addEventListener("click", () => { el("legend").hidden = !el("legend").hidden; el("legend-toggle").setAttribute("aria-expanded", String(!el("legend").hidden)); });
  el("coverage").addEventListener("click", async () => {
    if (ownerDocument.fullscreenElement === root.querySelector(".comparison-panel")) { try { await ownerDocument.exitFullscreen(); } catch { return; } }
    root.querySelector(".comparison-detail").scrollIntoView({ block: "start" }); el("search").focus({ preventScroll: true });
  });
  root.querySelectorAll("[data-comparison-marker-toggle]").forEach(button => button.addEventListener("click", () => { onMarkerToggle?.(button.dataset.comparisonMarkerToggle); syncWindowControls(); }));
  let fullscreenChanging = false;
  async function toggleFullscreen() {
    if (!active || fullscreenChanging) return;
    const panel = root.querySelector(".comparison-panel");
    if (typeof panel.requestFullscreen !== "function") return;
    fullscreenChanging = true;
    try {
      if (ownerDocument.fullscreenElement === panel) await ownerDocument.exitFullscreen();
      else await panel.requestFullscreen();
    } catch { el("fullscreen").title = "浏览器暂未允许全屏，可收起侧栏扩大图表。"; }
    finally { fullscreenChanging = false; }
  }
  el("fullscreen").addEventListener("click", toggleFullscreen);
  const fullscreenChanged = () => { finishHeightResize(); if (active) { el("fullscreen").textContent = ownerDocument.fullscreenElement === root.querySelector(".comparison-panel") ? "退出全屏" : "全屏"; syncInformation(); scheduleBase(); } };
  document.addEventListener("fullscreenchange", fullscreenChanged);
  const eventToggle = document.createElement("button"); eventToggle.type = "button"; eventToggle.className = "btn";
  eventToggle.dataset.comparisonMarkerToggle = "stockEvents"; eventToggle.textContent = "个股事件";
  eventToggle.addEventListener("click", () => { onMarkerToggle?.("stockEvents"); syncWindowControls(); });
  root.querySelector(".comparison-chart-actions").append(eventToggle);
  syncSort();
  syncWindowControls();
  const heightHandle = root.querySelector(".comparison-height-resize"), comparisonPlot = baseCanvas.parentElement;
  function syncHeightHandle() {
    const height = plotHeight ?? Math.round(comparisonPlot.getBoundingClientRect().height || 420);
    heightHandle.setAttribute("aria-valuemin", String(minPlotHeight)); heightHandle.setAttribute("aria-valuemax", String(maxPlotHeight));
    heightHandle.setAttribute("aria-valuenow", String(height)); heightHandle.setAttribute("aria-valuetext", (plotHeight === null ? "自动，" : "") + height + "像素");
  }
  function applyPlotHeight(value) {
    plotHeight = value === null ? null : Math.min(maxPlotHeight, Math.max(minPlotHeight, Math.round(value)));
    if (plotHeight === null) comparisonPlot.style.removeProperty("--comparison-plot-height");
    else comparisonPlot.style.setProperty("--comparison-plot-height", plotHeight + "px");
    comparisonPlot.dataset.plotHeight = plotHeight === null ? "auto" : String(plotHeight);
    syncHeightHandle();
    if (active) scheduleBase();
  }
  function finishHeightResize(event) {
    if (!heightDrag || event && (event.pointerId ?? 0) !== heightDrag.id) return;
    const previous = heightDrag; heightDrag = null;
    if (heightHandle.hasPointerCapture?.(previous.id)) { try { heightHandle.releasePointerCapture(previous.id); } catch { /* Capture may already be released. */ } }
    heightHandle.classList.remove("resizing"); ownerDocument.documentElement.classList.remove("resizing-comparison-height");
    if (previous.moved) onPlotHeightChange?.(plotHeight);
  }
  function moveHeightResize(event) {
    if (!heightDrag || (event.pointerId ?? 0) !== heightDrag.id) return;
    const dy = event.clientY - heightDrag.y;
    if (!heightDrag.moved && Math.abs(dy) < 3) return;
    heightDrag.moved = true; event.preventDefault(); applyPlotHeight(heightDrag.height + dy);
  }
  heightHandle.addEventListener("pointerdown", event => {
    if (!active || event.button !== 0 || event.isPrimary === false || ownerDocument.fullscreenElement === root.querySelector(".comparison-panel")) return;
    event.preventDefault(); event.stopPropagation(); heightHandle.focus({ preventScroll: true });
    heightDrag = { id: event.pointerId ?? 0, y: event.clientY, height: comparisonPlot.getBoundingClientRect().height || 420, moved: false };
    if (Number.isInteger(event.pointerId)) { try { heightHandle.setPointerCapture?.(event.pointerId); } catch { /* Window listeners also support dragging without capture. */ } }
    heightHandle.classList.add("resizing"); ownerDocument.documentElement.classList.add("resizing-comparison-height");
  });
  heightHandle.addEventListener("lostpointercapture", finishHeightResize);
  heightHandle.addEventListener("dblclick", event => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); finishHeightResize(); applyPlotHeight(null); onPlotHeightChange?.(null);
  });
  heightHandle.addEventListener("keydown", event => {
    if (!active || ownerDocument.fullscreenElement === root.querySelector(".comparison-panel") || event.isComposing || event.keyCode === 229) return;
    if (["ArrowUp", "ArrowDown", "Escape"].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault(); event.stopPropagation();
      applyPlotHeight(event.key === "Escape" ? null : (plotHeight ?? (comparisonPlot.getBoundingClientRect().height || 420)) + (event.key === "ArrowDown" ? 1 : -1) * (event.shiftKey ? 80 : 20));
      onPlotHeightChange?.(plotHeight);
    } else if (["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " ", "Backspace"].includes(event.key)) { event.preventDefault(); event.stopPropagation(); }
  });
  const heightWindow = ownerDocument.defaultView;
  heightWindow.addEventListener("pointermove", moveHeightResize, { passive: false });
  heightWindow.addEventListener("pointerup", finishHeightResize); heightWindow.addEventListener("pointercancel", finishHeightResize);
  applyPlotHeight(plotHeight);
  const resize = new ResizeObserver(() => { syncHeightHandle(); if (active) scheduleBase(); }); resize.observe(baseCanvas.parentElement);
  function contextChanged() {
    if (!active) return;
    if (getControls().filtering) { setFiltering(true); return; }
    syncWindowControls();
    const value = getContext(), nextScope = getScope();
    const nextKey = contextKey(value, nextScope.stocks);
    if (nextKey === signature || nextKey === queuedSignature) {
      loadRecent();
      if (nextKey === signature && (scopeLabel !== nextScope.label || scope.some((stock, i) => stock !== nextScope.stocks[i]))) {
        scope = [...nextScope.stocks]; scopeLabel = nextScope.label; syncScopeMetadata(); rebuildColors(); updateStatus(); renderRows(); highlightedText(); scheduleBase();
      } else syncInformation();
      syncComparisonStatistics();
      return;
    }
    if (!nextScope.stocks.length) { queuedSignature = nextKey; void load(); return; }
    cancel(); signature = "";
    queuedSignature = nextKey;
    stale = true; cursorIndex = null; cursorPinned = false; syncInformation();
    syncComparisonStatistics();
    clearRecent();
    scheduleRanking();
    setLoading(true, "正在更新对比数据…"); el("status").textContent = "股票范围或行情窗口已变化，正在更新对比…";
    timer = setTimeout(() => { timer = null; load(); }, 300);
  }
  async function refresh() {
    if (!active) return;
    const token = ++refreshGeneration;
    try {
      if (onRefreshReference && await onRefreshReference() === false) {
        if (active && token === refreshGeneration && !pending && !filtering && !getControls().loading) {
          setLoading(false);
          if (stale) el("status").textContent = "参考行情未完成载入，请查看页面提示。";
        }
        return;
      }
      if (!active || token !== refreshGeneration) return;
      await load(true);
    } catch (error) {
      if (active && token === refreshGeneration) {
        el("status").textContent = "参考行情刷新失败：" + error.message;
        setLoading(false);
      }
    }
  }
  function setFiltering(value) {
    if (filtering === value) return;
    filtering = value; root.querySelector(".comparison-plot").inert = value;
    if (value) {
      // Keep completed curves available until the new filter scope is known.
      // A date/threshold edit can retain exactly the same objects and timeline.
      const complete = processed === scope.length && !pending;
      cancel(); clearRecent(); if (!complete) signature = ""; stale = true;
      clearPlot(); el("rows").replaceChildren(); el("legend").replaceChildren();
      root.dataset.drawn = 0; setLoading(true, "正在筛选对比对象…");
      el("status").textContent = "正在按固定日期筛选对比对象，请等待筛选完成…";
      syncInformation();
      syncComparisonStatistics();
    } else {
      const nextScope = getScope();
      if (signature && contextKey(getContext(), nextScope.stocks) === signature) {
        stale = false; scope = [...nextScope.stocks]; scopeLabel = nextScope.label;
        syncScopeMetadata(); rebuildColors(); updateStatus(); renderRows(); highlightedText(); scheduleBase(); paintFocus();
      }
      contextChanged();
      syncComparisonStatistics();
    }
  }
  return {
    activate(value) { if (active === value) return; active = value; if (active) { signature = ""; recentSignature = ""; load(); } else { baselineStatistics.stop(); cursorIndex = null; cursorPinned = false; intervalColors.stop(); filtering = false; root.querySelector(".comparison-plot").inert = false; ++refreshGeneration; cancel(); recentController?.abort(); ++recentGeneration; clearTimeout(rankingTimer); rankingTimer = null; } },
    scopeChanged: contextChanged, contextChanged, highlight, getHighlighted: () => highlighted, isSelectionCleared: () => selectionCleared, syncInformation,
    getEventBars(key) { return !stale && informationKey === key && context ? (context.fullTimeline || context.timeline).map(at => informationData?.byAt.get(at) || null) : []; },
    focusTime(at) { const index = context?.timeline?.indexOf(at) ?? -1; if (index < 0) return false; cursorIndex = index; cursorPinned = true; paintFocus(); return true; },
    sortStocks, getRanking, getSortLabel,
    markersChanged() { if (!active || markerFrame !== null) return; markerFrame = requestAnimationFrame(() => { markerFrame = null; syncWindowControls(); paintMarkers(); paintFocus(); }); },
    refresh, setFiltering, syncBasket,
    getBaselineDate: () => baselineDate,
    getComparisonCurve: () => ({ ...comparisonCurve }),
    setComparisonCurve: value => applyComparisonCurve(value || { mode: "cumulative", lookback: 20 }, false),
    getPlotHeight: () => plotHeight,
    getComparisonStats: () => comparisonStatistics.capture(),
    setComparisonStats: (value, options) => comparisonStatistics.restore(value, options),
    openStatisticsInformation,
    setBaselineDate(value) {
      const next = value || "";
      if (next && !calendarDate(next)) throw new Error("0轴日期无效。");
      baselineDate = next;
      const input = el("baseline-date");
      if (input) input.value = next;
      if (active) contextChanged();
    },
    waitForContext() { if (!active) return; cancel(); baselineStatistics.stop(); clearRecent(); signature = ""; stale = true; syncWindowControls(); syncInformation(); el("status").textContent = "正在更新参考行情窗口…"; setLoading(true, "正在更新参考行情…"); },
    dispose() { active = false; ++refreshGeneration; cancel(); comparisonStatistics.dispose(); baselineStatistics.dispose(); intervalColors.dispose(); heightWindow.removeEventListener("pointermove", moveHeightResize); heightWindow.removeEventListener("pointerup", finishHeightResize); heightWindow.removeEventListener("pointercancel", finishHeightResize); recentController?.abort(); ++recentGeneration; clearTimeout(rankingTimer); resize.disconnect(); information.remove(); ownerDocument.removeEventListener("fullscreenchange", fullscreenChanged); }
  };
};
