/* All stocks in the navigation scope share the visible chart's close timeline. */
"use strict";
window.createStockComparison = ({ root, request, getScope, getContext, onHighlight, onAdjustWindow,
  getChartWindow = () => null, onChartWindowChange, getMarkers = () => [], getMarkerShape,
  getControls = () => ({}), onPeriodChange, onPresetChange, onRefreshReference, informationRoot, getStockInformation,
  onInformationChange, onEventMarker,
  onOpenMarkers, onOpenInformation, onMarkerToggle, onRankingChange, sortRoot, initialKey = null }) => {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const signed = value => (value > 0 ? "+" : "") + (Math.abs(value) < .005 ? 0 : value).toFixed(2) + "%";
  const color = key => `hsl(${Number(key) * 137.508 % 360} 65% 65%)`;
  root.innerHTML = `<header class="stock-heading comparison-heading"><div class="stock-identity"><div class="stock-name"><h2 data-comparison-name>股票对比</h2><span class="stock-code" data-comparison-code></span></div><div class="latest"><strong data-comparison-price>—</strong><span>元</span></div><span class="badge">股票对比</span><span class="comparison-heading-return">窗口涨幅 <b data-comparison-return>—</b></span></div><div class="view-switch-mount"></div><div class="stock-heading-actions"><div class="layout-controls-mount"></div><div class="header-utilities-mount"></div></div></header>
    <div class="range-toolbar comparison-range-toolbar" role="group" aria-label="股票对比周期和时间范围"><div class="comparison-period-options" role="group" aria-label="股票对比周期" data-comparison-periods></div><div class="comparison-range-presets" role="group" aria-label="股票对比时间范围" data-comparison-presets></div><strong class="window-range" data-comparison-dates></strong></div>
  <section class="panel comparison-panel">
    <div class="section-heading comparison-chart-heading"><h3>累计涨跌幅对比</h3><p class="section-note" data-comparison-status role="status" aria-live="polite"></p><div class="comparison-chart-actions"><button type="button" class="btn" data-comparison-marker-toggle="indices" aria-pressed="false">指数竖线</button><button type="button" class="btn" data-comparison-marker-toggle="industries" aria-pressed="false">行业竖线</button><button type="button" class="btn" data-comparison-marker-toggle="statistics" aria-pressed="false">统计标记</button><button type="button" class="btn" data-comparison-legend-toggle aria-expanded="true">图例</button><button type="button" class="btn" data-comparison-coverage>覆盖明细</button><button type="button" class="btn" data-comparison-information>图表信息</button></div></div>
    <div class="comparison-legend" data-comparison-legend></div>
    <div class="comparison-plot"><canvas class="comparison-base" aria-hidden="true"></canvas><svg class="comparison-markers" aria-hidden="true"></svg><canvas class="comparison-focus" tabindex="0" role="img" aria-label="股票累计涨跌幅对比，可按住Ctrl加滚轮或双指缩放、左右拖动、双击恢复全区间，左右键查看时间点，Shift加左右键平移，上下键或加减键缩放" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + -"></canvas></div>
    <p class="stats-padding comparison-highlight" data-comparison-highlight role="status" aria-live="polite">点击左侧股票或图中曲线高亮查看。</p>
    <p class="stats-padding section-note" data-comparison-cursor></p>
    <p class="stats-padding section-note comparison-marker-reading" data-comparison-marker-reading></p>
    <div class="comparison-timeline"><span data-comparison-first-date></span><input type="range" min="0" max="0" step="1" value="0" aria-label="股票对比日期窗口" data-comparison-slider disabled><span data-comparison-last-date></span></div>
    <div class="comparison-navigation"><div class="comparison-window-actions"><button type="button" class="btn" data-comparison-earliest>最早</button><button type="button" class="btn" data-comparison-backward>← 前移</button><button type="button" class="btn" data-comparison-forward>后移 →</button><button type="button" class="btn" data-comparison-latest>最新窗口</button></div><div class="comparison-zoom-actions"><span class="section-note" data-comparison-window></span><button type="button" class="btn" data-comparison-zoom="out" aria-label="缩小股票对比图">－ 缩小</button><button type="button" class="btn" data-comparison-zoom="in" aria-label="放大股票对比图">＋ 放大</button><button type="button" class="btn" data-comparison-reset>全区间</button><button type="button" class="btn" data-comparison-fullscreen>全屏</button></div></div>
    <p class="stats-padding section-note comparison-help-line">Ctrl＋滚轮 / 双指缩放 · 左右拖动平移 · 点击固定读数 · Esc取消固定</p>
    <details class="comparison-method"><summary>对比口径与标记设置</summary><p class="section-note" data-comparison-range></p><p class="section-note" data-comparison-baseline>统一起点收盘价为0%；起点缺行情的股票不参与，后续缺行情处断线。</p><p class="section-note">纵轴为累计涨跌幅。全部有效股票均绘制；概览保留峰谷并按需采样，高亮曲线加载完整数据。缺失位置不连接。</p><div class="comparison-chart-actions"><button type="button" class="btn" data-comparison-markers>标记设置</button><button type="button" class="btn" data-comparison-adjust>调整行情窗口</button><button type="button" class="btn" data-comparison-refresh>刷新 / 重试</button></div></details>
  </section>
  <section class="panel comparison-detail"><div class="section-heading"><h3>股票与覆盖明细</h3><label>筛选明细 <input type="search" data-comparison-search placeholder="股票名称 / 代码" autocomplete="off"></label></div>
    <div class="table-scroll" tabindex="0" aria-label="股票对比覆盖明细"><table class="market-table"><thead><tr><th>股票</th><th data-sort-column="recent" aria-sort="none"><button type="button" class="text-button" data-comparison-sort-column="recent">最近20日涨幅 ↕</button></th><th data-sort-column="window" aria-sort="descending"><button type="button" class="text-button" data-comparison-sort-column="window">窗口涨幅 ↓</button></th><th>实际截至</th><th>覆盖 / 参考点</th><th>状态</th></tr></thead><tbody data-comparison-rows></tbody></table></div>
    <div class="comparison-pagination"><button type="button" class="btn" data-comparison-prev>上一页</button><span data-comparison-page></span><button type="button" class="btn" data-comparison-next>下一页</button></div>
  </section>`;
  const el = name => root.querySelector(`[data-comparison-${name}]`);
  const ownerDocument = root.ownerDocument;
  const baseCanvas = root.querySelector(".comparison-base"), focusCanvas = root.querySelector(".comparison-focus");
  const markerSvg = root.querySelector(".comparison-markers");
  const information = document.createElement("div"); information.className = "chart-information-content comparison-information";
  information.innerHTML = '<h3 data-comparison-info-title>股票对比</h3><p class="section-note" data-comparison-info-status role="status"></p><dl>'
    + [["period", "行情周期"], ["window", "当前窗口"], ["baseline", "统一起点"], ["at", "行情时间"], ["value", "累计涨跌幅"], ["ohlc", "开高低收 / 元"], ["change", "本根涨跌幅"], ["volume", "成交量 / 股"], ["amount", "成交额 / 元"], ["coverage", "行情覆盖"], ["scope", "对比范围"]]
      .map(([key, label]) => `<dt>${label}</dt><dd data-comparison-info-${key}>—</dd>`).join("")
    + '</dl><p class="section-note" data-comparison-info-markers></p><p class="section-note">悬停查看，点击图形或使用左右键固定所选股票的时间点；Esc取消固定。数据缺失处不补值。</p>';
  const info = name => information.querySelector(`[data-comparison-info-${name}]`);
  let active = false, generation = 0, signature = "", context = null, scope = [], scopeLabel = "";
  let controller = null, focusController = null, timer = null, paintTimer = null, rowsTimer = null, baseFrame = null, focusFrame = null;
  let paintVersion = 0, baseDrawing = false, baseDirty = false, processed = 0, pending = false, page = 0;
  let highlighted = initialKey, exact = null, exactKey = null, focusPending = null, focusError = "", cursorIndex = null;
  let geometry = null, extent = [0, 0];
  let drag = null, suppressClick = false, markers = [], markerFrame = null;
  let zoom = null, zoomTimer = null, touchBlocked = false;
  let controlsKey = "", stale = false, cursorPinned = false, informationController = null, informationData = null, informationKey = null, informationPending = null, informationError = "", informationRefresh = false;
  let queuedSignature = null, refreshGeneration = 0;
  const markerDetails = new Map();
  const curves = new Map(), issues = new Map();
  const infoCache = new Map(), recent = new Map();
  let rankingTimer = null, recentController = null, recentSignature = "", recentGeneration = 0, recentProcessed = 0, recentPending = false, recentRange = "";
  let sort = { mode: "window", order: "desc", days: 20 };
  try {
    const saved = JSON.parse(localStorage.getItem("kline30.stock-comparison-sort.v1"));
    if (["window", "recent"].includes(saved?.mode) && ["asc", "desc"].includes(saved.order) && Number.isInteger(saved.days) && saved.days >= 1 && saved.days <= 3840) sort = saved;
  } catch { /* Keep usable sorting defaults when storage is unavailable. */ }
  function windowReturn(key) {
    const curve = curves.get(key);
    return !stale && curve && curve.lastAt === context?.timeline?.at(-1) ? curve.lastPct : null;
  }
  function getRanking(key) {
    const row = recent.get(key);
    return sort.mode === "recent" ? { value: row?.returnPct ?? null, reason: row?.reason ?? "最近交易日数据正在加载" }
      : { value: windowReturn(key), reason: stale ? "窗口正在更新" : issues.get(key) || (curves.has(key) && windowReturn(key) === null ? "缺少窗口末点行情" : "") };
  }
  function sortStocks(stocks) {
    return [...stocks].sort((a, b) => {
      const av = getRanking(a.key).value, bv = getRanking(b.key).value;
      if (Number.isFinite(av) !== Number.isFinite(bv)) return Number.isFinite(av) ? -1 : 1;
      return Number.isFinite(av) && av !== bv ? (sort.order === "asc" ? av - bv : bv - av) : a.code.localeCompare(b.code);
    });
  }
  function getSortLabel() { return (sort.mode === "window" ? "窗口涨幅" : `最近${sort.days}日`) + (sort.order === "asc" ? " ↑" : " ↓"); }
  function syncSort() {
    for (const button of sortRoot?.querySelectorAll("[data-sort-mode]") || []) button.setAttribute("aria-pressed", String(button.dataset.sortMode === sort.mode));
    for (const button of sortRoot?.querySelectorAll("[data-sort-order]") || []) button.setAttribute("aria-pressed", String(button.dataset.sortOrder === sort.order));
    const input = sortRoot?.querySelector("input"); if (input && document.activeElement !== input) input.value = sort.days;
    const status = sortRoot?.querySelector("[data-sort-status]");
    if (status) status.textContent = `当前列表 · 全部${getScope().stocks.length}只` + (recentPending ? ` · 最近${sort.days}日 ${recentProcessed}/${getScope().stocks.length}` : sort.mode === "recent" && recentRange ? ` · ${recentRange}` : "");
    for (const button of root.querySelectorAll("[data-comparison-sort-column]")) {
      const mode = button.dataset.comparisonSortColumn, selected = sort.mode === mode;
      button.textContent = (mode === "recent" ? `最近${sort.days}日涨幅` : "窗口涨幅") + (selected ? sort.order === "asc" ? " ↑" : " ↓" : " ↕");
      button.parentElement.setAttribute("aria-sort", selected ? sort.order === "asc" ? "ascending" : "descending" : "none");
    }
  }
  function renderLegend() {
    const chosen = scope.find(stock => stock.key === highlighted);
    const rows = [chosen, ...sortStocks(scope).filter(stock => stock.key !== highlighted)].filter(Boolean).slice(0, 5);
    el("legend").innerHTML = rows.map(stock => `<button type="button" class="text-button" data-comparison-key="${stock.key}" aria-pressed="${stock.key === highlighted}"><i class="comparison-color" style="background:${color(stock.key)}"></i>${esc(stock.name)} <span class="${windowReturn(stock.key) > 0 ? "up" : windowReturn(stock.key) < 0 ? "down" : "flat"}">${windowReturn(stock.key) === null ? "—" : signed(windowReturn(stock.key))}</span></button>`).join("") + (scope.length > rows.length ? `<span class="section-note">其余${scope.length - rows.length}只</span>` : "");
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
    if (!active || !sortRoot) return;
    const stocks = getScope().stocks, controls = getControls(), reference = getChartWindow()?.stockKey;
    if (!reference || !controls.adjust) return;
    const signature = JSON.stringify([reference, controls.adjust, sort.days, stocks.map(stock => stock.key).sort()]);
    if (!refresh && signature === recentSignature) return;
    recentController?.abort(); const abort = new AbortController(); recentController = abort;
    const token = ++recentGeneration, days = sort.days, adjust = controls.adjust;
    recentSignature = signature; recent.clear(); recentProcessed = 0; recentPending = Boolean(stocks.length); recentRange = ""; scheduleRanking();
    let offset = 0, dates = null;
    async function worker() {
      while (active && token === recentGeneration && offset < stocks.length) {
        const codes = stocks.slice(offset, offset += 8).map(stock => stock.key);
        try {
          const data = await request("/api/stock-comparison/recent", { method: "POST", signal: abort.signal, body: { codes, reference, days, adjust, refresh } });
          if (!active || token !== recentGeneration || abort.signal.aborted) return;
          const validDate = value => value === null || typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
          if (data.days !== days || data.adjust !== adjust || !validDate(data.start) || !validDate(data.end)
              || !Array.isArray(data.rows) || data.rows.length !== codes.length || new Set(data.rows.map(row => row.key)).size !== codes.length
              || data.rows.some(row => !codes.includes(row.key) || row.returnPct !== null && !Number.isFinite(row.returnPct) || typeof row.reason !== "string")) throw new Error("最近交易日涨跌幅响应无效。");
          const rangeKey = JSON.stringify([data.start, data.end]);
          if (dates !== null && dates !== rangeKey) throw new Error("日线日期范围已变化，请刷新排序。");
          dates = rangeKey;
          for (const row of data.rows) recent.set(row.key, row);
          recentRange = data.start && data.end ? `${data.start} — ${data.end}` : "";
        } catch (error) {
          if (token !== recentGeneration || abort.signal.aborted) return;
          for (const key of codes) recent.set(key, { returnPct: null, reason: error.message });
        }
        recentProcessed += codes.length; scheduleRanking();
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    await Promise.all([worker(), worker()]);
    if (token === recentGeneration) { recentPending = false; scheduleRanking(); }
  }
  sortRoot?.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button?.dataset.sortMode) changeSort({ mode: button.dataset.sortMode });
    if (button?.dataset.sortOrder) changeSort({ order: button.dataset.sortOrder });
  });
  sortRoot?.querySelector("input")?.addEventListener("change", event => {
    const days = Number(event.target.value);
    if (!Number.isInteger(days) || days < 1 || days > 3840) { event.target.setCustomValidity("请输入1—3840的整数交易日数量。"); event.target.reportValidity(); return; }
    event.target.setCustomValidity(""); changeSort({ days, mode: "recent" });
  });
  sortRoot?.querySelector("input")?.addEventListener("input", event => event.target.setCustomValidity(""));
  root.querySelectorAll("[data-comparison-sort-column]").forEach(button => button.addEventListener("click", () => changeSort({ mode: button.dataset.comparisonSortColumn, order: sort.mode === button.dataset.comparisonSortColumn && sort.order === "desc" ? "asc" : "desc" })));
  function contextKey(value, stocks) {
    return JSON.stringify([value?.stockKey, value?.period, value?.adjust, value?.timeline, stocks.map(stock => stock.key).sort()]);
  }
  function cancel() {
    queuedSignature = null;
    endZoom(false);
    endDrag(null, false);
    ++generation;
    controller?.abort(); focusController?.abort();
    informationController?.abort(); informationController = null;
    informationPending = null; informationData = null; informationKey = null; informationError = "";
    controller = focusController = null; focusPending = null; pending = false;
    clearTimeout(timer); clearTimeout(paintTimer); timer = paintTimer = null;
    clearTimeout(rowsTimer); rowsTimer = null;
    ++paintVersion;
    if (baseFrame !== null) cancelAnimationFrame(baseFrame);
    if (focusFrame !== null) cancelAnimationFrame(focusFrame);
    if (markerFrame !== null) cancelAnimationFrame(markerFrame);
    markerFrame = null;
    baseFrame = focusFrame = null; baseDrawing = baseDirty = false;
    root.setAttribute("aria-busy", "false");
  }
  function pack(row) {
    return { ...row, segments: row.segments.map(segment => new Float64Array(segment.flat())) };
  }
  function readResult(data, keys, pointCount) {
    if (!data || !Array.isArray(data.series) || !Array.isArray(data.issues)) throw new Error("股票对比响应格式无效。");
    const expected = new Set(keys), found = new Set();
    for (const row of [...data.series, ...data.issues]) {
      if (!expected.has(row.key) || found.has(row.key)) throw new Error("股票对比响应包含重复或错误股票。");
      found.add(row.key);
    }
    if (found.size !== expected.size) throw new Error("股票对比响应缺少股票处理结果。");
    for (const row of data.series) {
      if (!Array.isArray(row.segments) || !row.segments.length || !Number.isFinite(row.lastPct) || !Number.isInteger(row.count) || row.count < 1 || row.count > pointCount) throw new Error("股票对比曲线格式无效。");
      let last = -1;
      for (const segment of row.segments) {
        if (!Array.isArray(segment) || !segment.length) throw new Error("股票对比断线数据无效。");
        for (const point of segment) {
          if (!Array.isArray(point) || point.length !== 2 || !Number.isInteger(point[0]) || point[0] <= last || point[0] >= pointCount || !Number.isFinite(point[1])) throw new Error("股票对比时间点无效。");
          last = point[0];
        }
      }
      if (row.segments[0][0][0] !== 0 || row.segments[0][0][1] !== 0) throw new Error("股票对比缺少统一的0%起点。");
    }
    if (data.issues.some(row => typeof row.reason !== "string")) throw new Error("股票对比缺失原因无效。");
    return data;
  }
  function updateStatus() {
    root.setAttribute("aria-busy", String(pending));
    el("status").textContent = `${scopeLabel} · 已处理 ${processed.toLocaleString("zh-CN")} / ${scope.length.toLocaleString("zh-CN")} 只 · 参与 ${curves.size.toLocaleString("zh-CN")} 只 · 未参与 ${issues.size.toLocaleString("zh-CN")} 只${pending ? " · 正在加载…" : " · " + (scope.length ? curves.size ? "对比完成" : "没有可参与对比的股票，请查看明细" : "当前列表为空")}。`;
    root.dataset.processed = processed; root.dataset.participating = curves.size; root.dataset.excluded = issues.size;
    syncInformation();
    scheduleRanking();
  }
  function renderRows() {
    const query = el("search").value.trim().toLowerCase();
    const matches = sortStocks(scope).filter(stock => !query || [stock.name, stock.code, stock.key].some(value => value.toLowerCase().includes(query)));
    const pages = Math.max(1, Math.ceil(matches.length / 60)); page = Math.max(0, Math.min(page, pages - 1));
    el("rows").innerHTML = matches.slice(page * 60, (page + 1) * 60).map(stock => {
      const curve = curves.get(stock.key), issue = issues.get(stock.key);
      const recentRow = recent.get(stock.key), windowValue = windowReturn(stock.key);
      const reading = value => `<span class="${value > 0 ? "up" : value < 0 ? "down" : "flat"}">${Number.isFinite(value) ? signed(value) : "—"}</span>`;
      return `<tr${highlighted === stock.key ? ' class="comparison-selected"' : ""}><th scope="row"><button class="text-button" type="button" data-comparison-key="${stock.key}" aria-pressed="${highlighted === stock.key}"><i class="comparison-color" style="background:${color(stock.key)}"></i>${esc(stock.name)} ${esc(stock.code)}</button></th><td title="${esc(recentRow?.reason || "")}">${reading(recentRow?.returnPct)}</td><td title="${esc(windowValue === null ? issue || "缺少窗口末点行情" : "")}">${reading(windowValue)}</td><td>${esc(curve?.lastAt || "—")}</td><td>${curve ? `${curve.count} / ${context.timeline.length}` : "—"}</td><td>${esc(issue || (curve ? curve.missing ? "参与，含缺失时点" : "参与" : "等待加载"))}${curve?.meta?.factorWarning ? "；" + esc(curve.meta.factorWarning) : ""}${recentRow?.reason ? "；最近" + sort.days + "日：" + esc(recentRow.reason) : ""}</td></tr>`;
    }).join("") || '<tr><td colspan="6">没有匹配的股票</td></tr>';
    el("page").textContent = `${page + 1} / ${pages} · ${matches.length.toLocaleString("zh-CN")}只`;
    el("prev").disabled = page === 0; el("next").disabled = page === pages - 1;
  }
  function scheduleRows() {
    if (rowsTimer !== null) return;
    rowsTimer = setTimeout(() => { rowsTimer = null; renderRows(); }, 100);
  }
  function highlightedText() {
    const stock = scope.find(stock => stock.key === highlighted), curve = curves.get(highlighted);
    el("highlight").style.color = stock ? color(stock.key) : "";
    el("highlight").textContent = !stock ? "点击左侧股票或图中曲线高亮查看。" : `${stock.name} ${stock.code} · ${issues.get(highlighted) || (curve ? `末点 ${signed(curve.lastPct)} · 截至 ${curve.lastAt}${exactKey === highlighted ? " · 完整曲线" : focusError ? " · " + focusError : " · 正在加载完整曲线…"}` : "等待加载")}`;
    syncInformation();
    renderLegend();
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
      const cacheKey = key + ":" + captured.period + ":" + captured.adjust;
      const data = !informationRefresh && infoCache.has(cacheKey) ? infoCache.get(cacheKey) : await getStockInformation(key, captured, { signal: abort.signal, refresh: informationRefresh });
      if (!active || token !== generation || key !== highlighted || abort.signal.aborted) return;
      if (!data || data.key !== key || !Array.isArray(data.bars) || data.meta?.period && data.meta.period !== captured.period) throw new Error("所选股票行情信息不匹配。");
      informationData = { ...data, byAt: informationSnapshots(data, captured) }; informationKey = key;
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
    if (!active || !informationRoot) return;
    if (information.parentElement !== informationRoot) informationRoot.replaceChildren(information);
    const stock = scope.find(row => row.key === highlighted), curve = curves.get(highlighted), range = getChartWindow(), controls = getControls();
    el("name").textContent = stock?.name || "股票对比"; el("code").textContent = stock?.code || "";
    const last = !stale && informationKey === highlighted ? informationData?.bars.at(-1) : null;
    el("price").textContent = last ? last.c.toFixed(2) : "—";
    el("price").title = last ? `行情截至 ${last.date} ${last.time}` : informationError || "正在加载所选股票行情";
    const windowValue = windowReturn(highlighted); el("return").textContent = Number.isFinite(windowValue) ? signed(windowValue) : "—";
    el("return").className = windowValue > 0 ? "up" : windowValue < 0 ? "down" : "flat";
    info("title").textContent = stock ? `${stock.name} ${stock.code} · ${controls.periods?.[controls.period] || context?.periodLabel || "股票对比"}` : "股票对比 · 图表信息";
    info("period").textContent = controls.periods?.[controls.period] || context?.periodLabel || "—";
    info("window").innerHTML = range?.start ? `<span class="comparison-date">${esc(range.labelStart || range.start)}</span> — <span class="comparison-date">${esc(range.end)}</span>` : "—";
    info("scope").textContent = `${scopeLabel || "当前列表"} · ${curves.size} / ${scope.length}只参与`;
    info("baseline").textContent = stale ? "正在更新…" : context?.timeline?.[0] || "—";
    info("coverage").textContent = stale ? "正在更新…" : curve ? `${curve.count} / ${context.timeline.length}个参考点 · 缺失 ${curve.missing || 0}个` : issues.get(highlighted) || (stock ? "等待加载" : "未选择股票");
    info("status").textContent = stale ? "行情窗口正在更新，请等待新的股票信息。" : informationError ? "所选股票行情信息加载失败：" + informationError
      : !context?.timeline?.length ? "当前窗口没有可见的已收盘K线。" : stock ? (issues.get(highlighted) || (pending ? "正在加载对比数据…" : "所选股票行情")) : "点击左侧股票查看信息。";
    const at = stale ? null : cursorIndex === null ? curve?.lastAt || context?.timeline?.at(-1) : context?.timeline?.[cursorIndex];
    const value = stale ? null : cursorIndex === null ? curve?.lastPct ?? null : exactKey === highlighted ? pointValue(exact, cursorIndex) : null;
    info("at").textContent = at ? at + (cursorPinned ? " · 已固定" : "") : "—";
    info("value").textContent = stale ? "正在更新…" : value === null ? cursorIndex !== null && exactKey === highlighted ? "该时点无行情" : curve && cursorIndex !== null ? focusError || "精确数据加载中…" : "—" : signed(value);
    info("value").className = value > 0 ? "up" : value < 0 ? "down" : "flat";
    const bar = informationKey === highlighted && at ? informationData?.byAt.get(at) : null;
    const loading = stale ? "正在更新…" : informationError ? "—" : informationKey !== highlighted ? getStockInformation ? "行情信息加载中…" : "—" : "该时点无行情";
    info("ohlc").textContent = bar ? [bar.o, bar.h, bar.l, bar.c].map(value => value.toFixed(2)).join(" / ") : loading;
    info("change").textContent = bar ? signed((bar.c / bar.o - 1) * 100) : loading;
    info("volume").textContent = bar ? bar.v.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : loading;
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
        body: { codes: [key], period: captured.period, adjust: captured.adjust, timeline: captured.timeline, maxPoints: 0, refresh } }), [key], captured.timeline.length);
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
  function highlight(key, notify = true) {
    if (!getScope().stocks.some(stock => stock.key === key)) return;
    if (highlighted !== key) {
      focusController?.abort(); focusPending = null; exact = null; exactKey = null; focusError = "";
      informationController?.abort(); informationPending = null; informationData = null; informationKey = null; informationError = "";
    }
    highlighted = key; cursorIndex = null; cursorPinned = false;
    highlightedText(); renderRows(); paintFocus(); loadExact();
    if (notify) onHighlight?.(key);
  }
  async function load(refresh = false) {
    if (!active) return;
    const next = getContext(), nextScope = getScope();
    const nextKey = contextKey(next, nextScope.stocks);
    if (!refresh && nextKey === signature && (pending || processed === scope.length)) return;
    cancel(); signature = nextKey; context = next; scope = [...nextScope.stocks]; scopeLabel = nextScope.label;
    if (refresh) infoCache.clear();
    stale = false; informationRefresh = refresh;
    loadRecent(refresh);
    curves.clear(); issues.clear(); processed = 0; page = 0; extent = [0, 0]; geometry = null;
    root.dataset.drawn = 0;
    exact = null; exactKey = null; focusError = ""; cursorIndex = null; cursorPinned = false;
    clearPlot();
    syncWindowControls();
    if (!context?.timeline?.length) {
      el("range").textContent = "跟随行情分析当前窗口";
      el("status").textContent = "当前行情窗口没有可见的已收盘K线。请返回行情分析选择有数据的股票或显示时段。";
      root.dataset.processed = 0; root.dataset.participating = 0; root.dataset.excluded = 0;
      el("rows").replaceChildren(); el("page").textContent = ""; clearPlot(); highlightedText(); return;
    }
    el("range").textContent = `跟随 ${context.stockName} · ${context.periodLabel} · ${context.timeline[0]} — ${context.timeline.at(-1)}`;
    el("baseline").textContent = `统一起点 ${context.timeline[0]} 的收盘价为0%；起点缺行情的股票不参与，后续缺行情处断线。`;
    if (!scope.some(stock => stock.key === highlighted)) highlighted = scope.some(stock => stock.key === context.stockKey) ? context.stockKey : scope[0]?.key || null;
    onHighlight?.(highlighted);
    const abort = new AbortController(); controller = abort; const token = generation;
    let offset = 0; pending = Boolean(scope.length);
    updateStatus(); renderRows(); highlightedText(); scheduleBase();
    async function worker() {
      while (active && token === generation && offset < scope.length) {
        const keys = scope.slice(offset, offset += 8).map(stock => stock.key);
        try {
          const data = readResult(await request("/api/stock-comparison/query", { method: "POST", signal: abort.signal,
            body: { codes: keys, period: next.period, adjust: next.adjust, timeline: next.timeline, maxPoints: 800, refresh } }), keys, next.timeline.length);
          if (token !== generation || abort.signal.aborted) return;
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
    if (active && token === generation) { pending = false; updateStatus(); renderRows(); scheduleBase(); }
  }
  function clearPlot() {
    markerSvg.replaceChildren(); markers = []; markerDetails.clear();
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
  function drawCurve(drawing, curve, geo, alpha, lineWidth) {
    drawing.strokeStyle = color(curve.key); drawing.fillStyle = color(curve.key); drawing.globalAlpha = alpha; drawing.lineWidth = lineWidth;
    for (const segment of curve.segments) {
      drawing.beginPath();
      for (let i = 0; i < segment.length; i += 2) {
        const x = geo.x(segment[i]), y = geo.y(segment[i + 1]);
        if (!i) drawing.moveTo(x, y); else drawing.lineTo(x, y);
      }
      drawing.stroke();
      if (segment.length === 2) { drawing.beginPath(); drawing.arc(geo.x(segment[0]), geo.y(segment[1]), 2, 0, Math.PI * 2); drawing.fill(); }
    }
    drawing.globalAlpha = 1;
  }
  function scheduleBase() {
    if (!active || !context) return;
    baseDirty = true;
    if (baseDrawing || paintTimer !== null) return;
    paintTimer = setTimeout(() => { paintTimer = null; paintBase(); }, 250);
  }
  function paintBase() {
    if (!active || !context) return;
    baseDirty = false; baseDrawing = true;
    const token = ++paintVersion, bounds = baseCanvas.parentElement.getBoundingClientRect();
    const width = Math.max(280, bounds.width), height = Math.max(300, bounds.height || 420);
    const pad = Math.max(1, (extent[1] - extent[0]) * .08), min = extent[0] - pad, max = extent[1] + pad;
    const geo = { width, height, left: 66, right: width - 16, top: 22, bottom: height - 42,
      x: index => 66 + (width - 82) * (context.timeline.length === 1 ? .5 : index / (context.timeline.length - 1)),
      y: value => height - 42 - (value - min) / (max - min) * (height - 64) };
    let drawing, buffer;
    try {
      buffer = document.createElement("canvas"); drawing = configure(buffer, width, height);
      if (!drawing) throw new Error();
    } catch {
      baseDrawing = false; el("cursor").textContent = "浏览器不支持Canvas，可在下方明细查看股票表现。"; return;
    }
    drawing.font = "12px sans-serif"; drawing.fillStyle = "#91a1b8";
    for (let tick = 0; tick <= 4; tick++) {
      const value = min + (max - min) * tick / 4, y = geo.y(value);
      drawing.strokeStyle = "#253448"; drawing.lineWidth = 1; drawing.beginPath(); drawing.moveTo(geo.left, y); drawing.lineTo(geo.right, y); drawing.stroke();
      drawing.textAlign = "right"; drawing.fillText(value.toFixed(1) + "%", geo.left - 8, y + 4);
    }
    drawing.strokeStyle = "#8195ae"; drawing.setLineDash([4, 4]); drawing.beginPath(); drawing.moveTo(geo.left, geo.y(0)); drawing.lineTo(geo.right, geo.y(0)); drawing.stroke(); drawing.setLineDash([]);
    const tickLabel = stamp => width < 500 ? stamp.slice(0, 10) : stamp;
    drawing.textAlign = "left"; drawing.fillText(tickLabel(context.timeline[0]), geo.left, height - 14);
    if (context.timeline.length > 1) { drawing.textAlign = "right"; drawing.fillText(tickLabel(context.timeline.at(-1)), geo.right, height - 14); }
    const rows = [...curves.values()]; let index = 0;
    function step() {
      baseFrame = null;
      if (!active || token !== paintVersion) return;
      const deadline = performance.now() + 8;
      do { if (index < rows.length) drawCurve(drawing, rows[index++], geo, .35, 1); } while (index < rows.length && performance.now() < deadline);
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
    markerSvg.replaceChildren(); markerDetails.clear(); markers = [];
    if (!active || !geometry || !context) return;
    const geo = geometry, namespace = "http://www.w3.org/2000/svg";
    const node = (tag, attrs, parent) => {
      const element = document.createElementNS(namespace, tag);
      for (const [key, value] of Object.entries(attrs || {})) element.setAttribute(key, value);
      parent.append(element); return element;
    };
    markerSvg.setAttribute("viewBox", `0 0 ${geo.width} ${geo.height}`);
    const clipId = `${root.id}-comparison-marker-clip`;
    const clip = node("clipPath", { id: clipId }, node("defs", {}, markerSvg));
    node("rect", { x: geo.left - 4, y: geo.top, width: geo.right - geo.left + 8, height: geo.bottom - geo.top }, clip);
    const layer = node("g", { "data-comparison-marker-shapes": "" }, node("g", { "clip-path": `url(#${clipId})` }, markerSvg));
    const slotWidth = (geo.right - geo.left) / Math.max(1, context.timeline.length);
    const dateSlotWidth = (geo.right - geo.left) / new Set(context.timeline.map(at => at.slice(0, 10))).size;
    for (const marker of getMarkers(context, highlighted, informationKey === highlighted ? informationData : null)) {
      if (!Number.isInteger(marker.index) || marker.index < 0 || marker.index >= context.timeline.length) continue;
      const options = { x: geo.x(marker.index), y: geo.top + 7, top: geo.top, bottom: geo.bottom, panelBottom: geo.bottom,
        slotWidth: marker.at ? slotWidth : dateSlotWidth };
      const shape = getMarkerShape ? getMarkerShape(marker, options) : { tag: "line", attrs: { x1: options.x, x2: options.x,
        y1: geo.top, y2: geo.bottom, stroke: marker.color || "#91a1b8", "stroke-width": 1.25, "stroke-dasharray": "6,4" } };
      if (!shape) continue;
      const element = node(shape.tag, { ...shape.attrs, "data-comparison-marker-kind": marker.kind,
        "data-comparison-marker-at": marker.at || marker.date, "data-event-style": marker.style }, layer);
      node("title", {}, element).textContent = marker.title;
      if (shape.rootMark) node(shape.rootMark.tag, { ...shape.rootMark.attrs, "data-reference-root-date": marker.date }, layer).textContent = shape.rootMark.text;
      if (marker.kind === "stockEvent" && marker.events.length > 1) node("text", { x: options.x + 7,
        y: marker.up ? geo.bottom - 10 : geo.top + 16, fill: marker.color, "font-size": 10 }, layer).textContent = marker.events.length;
      markers.push(marker);
      const key = marker.at || marker.date;
      if (!markerDetails.has(key)) markerDetails.set(key, []);
      if (!markerDetails.get(key).includes(marker.title)) markerDetails.get(key).push(marker.title);
    }
    root.dataset.markers = markers.length;
  }
  function paintFocus() {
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
        if (curve) drawCurve(drawing, curve, geo, 1, 2.5);
        drawing.restore();
        markerSvg.querySelector("[data-comparison-marker-shapes]")?.setAttribute("transform", `translate(${dx} 0) scale(${scale} 1)`);
        el("cursor").textContent = zoom ? `缩放预览：${zoom.nextCount}个观察${context.period === "week" || context.period === "month" ? "周期" : "日"}，结束后更新数据和统一0%起点…` : drag.nextStart === drag.start ? "已到行情边界。" : "松开后更新日期窗口和统一0%起点…";
        el("marker-reading").textContent = "";
        syncInformation();
        return;
      }
      if (curve) drawCurve(drawing, curve, geo, 1, 2.5);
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
    if (x < geometry.left || x > geometry.right) return null;
    return Math.max(0, Math.min(context.timeline.length - 1, Math.round((x - geometry.left) / (geometry.right - geometry.left) * (context.timeline.length - 1))));
  }
  function syncWindowControls() {
    const range = getChartWindow(), controls = getControls(), unit = controls.unit || (context?.period === "week" ? "周" : context?.period === "month" ? "月" : "天");
    const nextControlsKey = JSON.stringify([controls.periods, controls.presets]);
    if (nextControlsKey !== controlsKey) {
      controlsKey = nextControlsKey;
      el("periods").innerHTML = Object.entries(controls.periods || {}).map(([period, label]) => `<button type="button" class="btn" data-comparison-period="${esc(period)}" aria-pressed="false">${esc(label)}</button>`).join("");
      el("presets").innerHTML = (controls.presets || []).map(preset => `<button type="button" class="btn" data-comparison-days="${preset.count}" title="${esc(preset.title)}" aria-pressed="false">${esc(preset.label)}</button>`).join("");
    }
    for (const button of el("periods").querySelectorAll("button")) {
      const selected = button.dataset.comparisonPeriod === controls.period;
      button.setAttribute("aria-pressed", String(selected)); button.tabIndex = selected ? 0 : -1; button.disabled = !onPeriodChange;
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
    el("first-date").textContent = controls.firstDate || ""; el("last-date").textContent = controls.lastDate || "";
    el("earliest").disabled = el("backward").disabled = !range || controls.loading || range.startIndex === 0;
    el("forward").disabled = !range || controls.loading || range.startIndex + range.count >= range.total;
    el("backward").title = `前移10${unit}`; el("forward").title = `后移10${unit}`;
    root.querySelector('[data-comparison-zoom="in"]').disabled = !range || controls.loading || !context?.timeline?.length || range.count <= 1;
    root.querySelector('[data-comparison-zoom="out"]').disabled = !range || controls.loading || !context?.timeline?.length || range.count >= range.total;
    el("reset").disabled = !range || controls.loading || !context?.timeline?.length || range.count >= range.total;
    el("window").textContent = range ? `视窗 ${range.count} / ${range.total}${context?.period === "week" ? "周" : context?.period === "month" ? "月" : "天"}` : "";
    el("latest").disabled = !range || controls.loading || range.startIndex + range.count >= range.total;
    el("markers").disabled = !onOpenMarkers;
    el("information").disabled = !onOpenInformation;
    for (const button of root.querySelectorAll("[data-comparison-marker-toggle]")) { button.setAttribute("aria-pressed", String(Boolean(controls.markerVisibility?.[button.dataset.comparisonMarkerToggle]))); button.disabled = !onMarkerToggle; }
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
    return x < geometry.left || x > geometry.right ? null : (x - geometry.left) / (geometry.right - geometry.left);
  }
  function startZoom(kind, anchor) {
    const range = getChartWindow();
    if (!active || getControls().loading || !geometry || !context?.timeline?.length || !range || range.total <= 1 || !onChartWindowChange) return false;
    endDrag(null, false); endZoom(false);
    zoom = { kind, anchor, point: range.startIndex + anchor * range.count, start: range.startIndex,
      count: range.count, total: range.total, floatingCount: range.count, nextStart: range.startIndex, nextCount: range.count };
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
    markerSvg.querySelector("[data-comparison-marker-shapes]")?.removeAttribute("transform");
    paintFocus();
    if (commit) changeWindow(ended.nextStart, ended.nextCount);
  }
  function resetWindow() {
    endZoom(false); endDrag(null, false);
    const range = getChartWindow(); if (range) changeWindow(0, range.total);
  }
  focusCanvas.addEventListener("wheel", event => {
    if (!event.ctrlKey || !event.deltaY || event.altKey || event.metaKey || event.shiftKey || zoom?.kind === "pinch") return;
    const anchor = zoomAnchor(event.clientX); if (anchor === null) return;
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
    markerSvg.querySelector("[data-comparison-marker-shapes]")?.removeAttribute("transform");
    if (focusCanvas.hasPointerCapture?.(ended.id)) focusCanvas.releasePointerCapture(ended.id);
    paintFocus();
    if (commit && ended.active) changeWindow(ended.nextStart, ended.count);
  }
  focusCanvas.addEventListener("pointerdown", event => {
    if (touchBlocked || getControls().loading) return;
    if (zoom) { endZoom(); return; }
    if (event.button !== 0 || event.isPrimary === false || !geometry || pointerIndex(event) === null || !onChartWindowChange) return;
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
  focusCanvas.addEventListener("pointerup", event => endDrag(event));
  for (const type of ["pointercancel", "lostpointercapture"]) focusCanvas.addEventListener(type, event => endDrag(event, false));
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
  el("rows").addEventListener("click", event => { const key = event.target.closest("[data-comparison-key]")?.dataset.comparisonKey; if (key) highlight(key); });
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
  el("earliest").addEventListener("click", () => moveWindow(0));
  el("backward").addEventListener("click", () => moveWindow((getChartWindow()?.startIndex || 0) - 10));
  el("forward").addEventListener("click", () => moveWindow((getChartWindow()?.startIndex || 0) + 10));
  root.querySelectorAll("[data-comparison-zoom]").forEach(button => button.addEventListener("click", () => zoomWindow(button.dataset.comparisonZoom === "in" ? 1.5 : 1 / 1.5)));
  el("reset").addEventListener("click", resetWindow);
  focusCanvas.addEventListener("dblclick", event => { event.preventDefault(); resetWindow(); });
  el("latest").addEventListener("click", () => { endZoom(); endDrag(null, false); const range = getChartWindow(); if (range) changeWindow(range.total - range.count, range.count); });
  el("markers").addEventListener("click", () => onOpenMarkers?.());
  el("information").addEventListener("click", () => onOpenInformation?.());
  el("legend").addEventListener("click", event => { const key = event.target.closest("[data-comparison-key]")?.dataset.comparisonKey; if (key) highlight(key); });
  el("legend-toggle").addEventListener("click", () => { el("legend").hidden = !el("legend").hidden; el("legend-toggle").setAttribute("aria-expanded", String(!el("legend").hidden)); });
  el("coverage").addEventListener("click", () => { root.querySelector(".comparison-detail").scrollIntoView({ block: "start" }); el("search").focus({ preventScroll: true }); });
  root.querySelectorAll("[data-comparison-marker-toggle]").forEach(button => button.addEventListener("click", () => { onMarkerToggle?.(button.dataset.comparisonMarkerToggle); syncWindowControls(); }));
  el("fullscreen").addEventListener("click", () => {
    const panel = root.querySelector(".comparison-panel");
    const changed = document.fullscreenElement === panel ? document.exitFullscreen?.() : panel.requestFullscreen?.();
    changed?.catch(() => { el("fullscreen").title = "浏览器暂未允许全屏，可收起侧栏扩大图表。"; });
  });
  const fullscreenChanged = () => { if (active) { el("fullscreen").textContent = document.fullscreenElement === root.querySelector(".comparison-panel") ? "退出全屏" : "全屏"; scheduleBase(); } };
  document.addEventListener("fullscreenchange", fullscreenChanged);
  const eventToggle = document.createElement("button"); eventToggle.type = "button"; eventToggle.className = "btn";
  eventToggle.dataset.comparisonMarkerToggle = "stockEvents"; eventToggle.textContent = "个股事件";
  eventToggle.addEventListener("click", () => { onMarkerToggle?.("stockEvents"); syncWindowControls(); });
  root.querySelector(".comparison-chart-actions").append(eventToggle);
  syncSort();
  syncWindowControls();
  const resize = new ResizeObserver(() => { if (active) scheduleBase(); }); resize.observe(baseCanvas.parentElement);
  function contextChanged() {
    if (!active) return;
    syncWindowControls();
    loadRecent();
    const value = getContext(), nextScope = getScope();
    const nextKey = contextKey(value, nextScope.stocks);
    if (nextKey === signature || nextKey === queuedSignature) {
      if (nextKey === signature && scopeLabel !== nextScope.label) {
        scope = [...nextScope.stocks]; scopeLabel = nextScope.label; updateStatus(); renderRows();
      } else syncInformation();
      return;
    }
    cancel(); signature = "";
    queuedSignature = nextKey;
    stale = true; cursorIndex = null; cursorPinned = false; syncInformation();
    scheduleRanking();
    root.setAttribute("aria-busy", "true"); el("status").textContent = "股票范围或行情窗口已变化，正在更新对比…";
    timer = setTimeout(() => { timer = null; load(); }, 300);
  }
  async function refresh() {
    if (!active) return;
    const token = ++refreshGeneration;
    try {
      if (onRefreshReference && await onRefreshReference() === false) return;
      if (!active || token !== refreshGeneration) return;
      await load(true);
    } catch (error) {
      if (active && token === refreshGeneration) {
        el("status").textContent = "参考行情刷新失败：" + error.message;
        root.setAttribute("aria-busy", "false");
      }
    }
  }
  return {
    activate(value) { if (active === value) return; active = value; if (active) { signature = ""; recentSignature = ""; load(); } else { ++refreshGeneration; cancel(); recentController?.abort(); ++recentGeneration; clearTimeout(rankingTimer); rankingTimer = null; } },
    scopeChanged: contextChanged, contextChanged, highlight, getHighlighted: () => highlighted, syncInformation,
    getEventBars(key) { return !stale && informationKey === key && context ? (context.fullTimeline || context.timeline).map(at => informationData?.byAt.get(at) || null) : []; },
    focusTime(at) { const index = context?.timeline?.indexOf(at) ?? -1; if (index < 0) return false; cursorIndex = index; cursorPinned = true; paintFocus(); return true; },
    sortStocks, getRanking, getSortLabel,
    markersChanged() { if (!active || markerFrame !== null) return; markerFrame = requestAnimationFrame(() => { markerFrame = null; syncWindowControls(); paintMarkers(); paintFocus(); }); },
    refresh,
    waitForContext() { if (!active) return; cancel(); signature = ""; stale = true; syncWindowControls(); syncInformation(); el("status").textContent = "正在更新参考行情窗口…"; root.setAttribute("aria-busy", "true"); },
    dispose() { active = false; ++refreshGeneration; cancel(); recentController?.abort(); ++recentGeneration; clearTimeout(rankingTimer); resize.disconnect(); information.remove(); ownerDocument.removeEventListener("fullscreenchange", fullscreenChanged); }
  };
};
