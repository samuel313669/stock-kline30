(() => {
  "use strict";
  const TIMES = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"];
  const PERIODS = { "5": "5分钟", "15": "15分钟", "30": "30分钟", "60": "60分钟", "120": "120分钟", day: "日线", week: "周线", month: "月线", cycle: "涨跌段" };
  const BASE_PERIODS = Object.fromEntries(Object.entries(PERIODS).filter(([key]) => key !== "cycle"));
  const CYCLE_BASES = { close: "相邻收盘涨跌", body: "本根收盘与开盘", low: "相邻最低价涨跌", high: "相邻最高价涨跌", open: "相邻开盘价涨跌" };
  let cycleBasePeriod = "30", cycleBasis = "close", priceScale = "linear";
  const MAX_DAILY_HISTORY = 3840;
  function timesForPeriod(period) {
    if (period === "cycle") return timesForPeriod(cycleBasePeriod);
    if (["day", "week", "month"].includes(period)) return ["15:00"];
    const minutes = Number(period), ends = [];
    for (const start of [570, 780]) for (let end = start + minutes; end <= start + 120; end += minutes) ends.push(`${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`);
    return ends;
  }
  const barsPerWindowUnit = period => period === "cycle" ? 1 : timesForPeriod(period).length;
  let timeframe = "30";
  const selectedBasePeriod = () => timeframe === "cycle" ? cycleBasePeriod : timeframe;
  const chartPeriodLabel = (period = timeframe, base = cycleBasePeriod) => period === "cycle" ? `${PERIODS[base]} · 涨跌段` : PERIODS[period];
  const savedCycleEnabled = value => typeof value?.cycleEnabled === "boolean" ? value.cycleEnabled : value?.period === "cycle";
  const savedBasePeriod = value => value?.period === "cycle" ? value.cycleBasePeriod || "30" : value?.period || "30";
  const timeSelections = new Map([["30", new Set(TIMES)]]);
  const requestedWindows = new Map([["5", 5], ["15", 20], ["day", 480], ["week", 480], ["month", 480]]);
  function selectionForPeriod(period) {
    if (!timeSelections.has(period)) timeSelections.set(period, new Set(timesForPeriod(period)));
    return timeSelections.get(period);
  }
  const isIndexKey = key => typeof key === "string" && /^index-(sh|sz|bj)-\d{6}$/.test(key);
  const stockCacheKey = (key = activeKey, mode = adjustment, period = timeframe, cycleState = null) => key + ":" + (isIndexKey(key) ? "none" : mode) + ":" + (period === "cycle" ? `cycle-${cycleState?.cycleBasePeriod || cycleBasePeriod}-${cycleState?.cycleBasis || cycleBasis}` : period);
  const instrumentPath = key => (isIndexKey(key) ? instrumentForKey(key)?.category === "概念" ? "/api/board-indices/" : "/api/industry-indices/" : "/api/stocks/") + encodeURIComponent(key);
  const cycleDescriptor = () => app.querySelector(".stock-view")?.stockData?.cycleContext;
  function cycleQuery(period, context = null) {
    if (period !== "cycle") return "";
    const cycle = context || { basePeriod: cycleBasePeriod, basis: cycleBasis };
    return "&" + new URLSearchParams({ basePeriod: cycle.basePeriod, basis: cycle.basis, ...(cycle.adjust ? { referenceAdjust: cycle.adjust } : {}),
      ...(cycle.reference ? { reference: cycle.reference } : {}), ...(cycle.signature ? { cycleSignature: cycle.signature } : {}) });
  }
  const isIndexCategory = kind => ["industryIndices", "conceptIndices"].includes(kind);
  const DEFAULT_WINDOW_DAYS = 60;
  const dateFormatter = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
  const TODAY = dateFormatter.format(new Date());
  const YEAR = TODAY.slice(0, 4);
  let pageTitle = document.title;
  function setPageTitle(title = pageTitle) {
    pageTitle = title;
    document.title = pageTitle + " · " + dateFormatter.format(new Date());
  }
  setPageTitle();
  window.setInterval(() => setPageTitle(), 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) setPageTitle(); });
  const app = document.getElementById("app");
  const stockList = document.getElementById("stock-list");
  const search = document.getElementById("stock-search");
  const stockSearchTitle = search.title;
  const loadStatus = document.getElementById("load-status");
  const adjustmentSelect = document.getElementById("adjustment");
  const shortcutHelp = document.getElementById("shortcut-help");
  const shortcutsEnabled = document.getElementById("shortcuts-enabled");
  shortcutsEnabled.checked = true;
  const API_BASE = location.protocol === "file:" ? "http://127.0.0.1:18788" : "";
  const PAGE_SIZE = 60;
  const views = new Map();
  // Visibility and requested zoom are shared; each stock keeps its date position.
  let selected = selectionForPeriod(timeframe);
  let sharedWindowDays = DEFAULT_WINDOW_DAYS;
  let sharedWindowBars = null;
  const viewStates = new Map();
  const summaries = new Map();
  let selectionRequest = null;
  let stocks = [];
  let stockMarketCounts = {};
  let industryIndices = [], conceptIndices = [], industryIndicesState = "idle", industryIndicesError = "", industryIndicesVersion = 0;
  const instrumentForKey = key => stocks.find(stock => stock.key === key) || industryIndices.find(index => index.key === key) || conceptIndices.find(index => index.key === key);
  const indexListForCategory = kind => kind === "conceptIndices" ? conceptIndices : industryIndices;
  const instrumentLabel = stock => isIndexKey(stock?.key) ? stock.category === "概念" ? "概念指数" : "行业指数" : "股票";
  let activeKey = null;
  let loading = false;
  let page = 0;
  let market = "all";
  let adjustment = "qfq";
  let selectionVersion = 0;
  let displayedSelection = null;
  const stockLoadToast = document.createElement("aside"); stockLoadToast.className = "stock-load-toast"; stockLoadToast.hidden = true;
  stockLoadToast.setAttribute("aria-live", "polite"); document.body.append(stockLoadToast);
  let activeView = "chart";
  let stockComparison = null;
  let comparisonFilter = null, savedComparisonFilter = null;
  let comparisonStockKey = null;
  const comparisonAddedStocks = new Set();
  const isChartView = () => activeView === "chart" || activeView === "trading";
  let tradingSystem = null;
  let tradingChartExpanded = false;
  let activeToolTab = "primary";
  let marketStatistics = null;
  let indicatorStatistics = null;
  let chartStatisticsMarkers = null;
  let stockEventMarkers = null;
  let chartMarkers = null;
  let statisticsTab = "slots";
  try { if (localStorage.getItem("kline30.statistics-tab.v1") === "indicators") statisticsTab = "indicators"; } catch { }
  let referenceMarkers = new Map();
  const indicators = window.KlineIndicators;
  const indicatorParameters = window.KlineIndicatorParameters;
  if (!window.KlineIndustryBreadth?.create) throw new Error("行业占比脚本未加载，请重启本机行情服务后重新加载页面。");
  const INDICATORS_KEY = "kline30.chart-indicators.v3";
  let chartSettings = indicators.normalizeSettings(indicators.defaults());
  for (const key of [INDICATORS_KEY, "kline30.chart-indicators.v2", "kline30.chart-indicators.v1"]) {
    try {
      const savedIndicators = JSON.parse(localStorage.getItem(key));
      if (!savedIndicators) continue;
      chartSettings = indicators.activateSubPane(indicators.normalizeSettings(savedIndicators));
      if (key !== INDICATORS_KEY || savedIndicators.colorMode !== chartSettings.colorMode) try { localStorage.setItem(INDICATORS_KEY, JSON.stringify(chartSettings)); } catch { /* Use the migrated settings in memory. */ }
      break;
    } catch { /* Try legacy preferences before using the standard chart. */ }
  }
  const LAYOUT_KEY = "kline30.layout.v1";
  let sidebarVisibility = { left: true, right: true };
  try {
    const savedLayout = JSON.parse(localStorage.getItem(LAYOUT_KEY));
    if (typeof savedLayout?.left === "boolean" && typeof savedLayout?.right === "boolean") sidebarVisibility = { left: savedLayout.left, right: savedLayout.right };
  } catch { /* Unavailable preferences keep both sidebars visible. */ }
  const layoutControls = document.querySelector(".layout-controls");
  const layoutControlsHome = document.getElementById("layout-controls-home");
  const viewSwitch = document.querySelector(".view-switch");
  const headerUtilities = document.querySelector(".header-utility-menu");
  let compactHeader = window.innerWidth <= 760;
  let narrowLayout = window.innerWidth <= 1100;
  let mobileSidebar = null;
  let pointerSelect = null;
  function revealIndicatorButton(button) {
    const strip = button?.closest(".indicator-strip");
    if (!strip?.clientWidth) return;
    const bounds = strip.getBoundingClientRect(), item = button.getBoundingClientRect();
    if (item.left < bounds.left + 3) strip.scrollLeft -= bounds.left + 3 - item.left;
    else if (item.right > bounds.right - 3) strip.scrollLeft += item.right - bounds.right + 3;
  }
  function bindIndicatorStrips(root) {
    for (const strip of root.querySelectorAll(".indicator-strip")) {
      strip.addEventListener("focusin", event => revealIndicatorButton(event.target.closest("button")));
      strip.addEventListener("wheel", event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || strip.scrollWidth <= strip.clientWidth) return;
        const previous = strip.scrollLeft, scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
        strip.scrollLeft += event.deltaY * scale;
        if (strip.scrollLeft !== previous) { event.preventDefault(); event.stopPropagation(); }
      }, { passive: false });
    }
  }
  document.addEventListener("pointerdown", event => { pointerSelect = event.target.closest?.("select") || null; }, true);
  document.addEventListener("keydown", () => { pointerSelect = null; }, true);
  function focusChart(origin = null) {
    const comparison = activeView === "comparison";
    if ((!isChartView() && !comparison) || mobileSidebar || (comparison ? document.getElementById("stock-comparison") : app).getAttribute("aria-busy") === "true" || document.querySelector("dialog[open]")) return false;
    if (origin?.closest?.("#trading-settings")) return false;
    if (origin && document.activeElement !== origin && document.activeElement !== document.body) return false;
    const plot = comparison ? document.querySelector("#stock-comparison .comparison-focus") : app.querySelector(".chart-scroll");
    if (!plot) return false;
    plot.focus({ preventScroll: true });
    return true;
  }
  const resumeShortcuts = document.getElementById("resume-chart-shortcuts");
  function updateShortcutState() {
    const target = document.activeElement;
    const editor = target instanceof Element && target.matches("input:not([type='checkbox']), textarea, select, [contenteditable='true']");
    const group = target instanceof Element && target.closest("[role='tablist'], .indicator-options, .candle-color-buttons, .opening-trend-color-buttons, .candle-style-buttons, .chart-period-options, .chart-main-shortcuts, .sub-chart-toolbar");
    const busy = app.getAttribute("aria-busy") === "true";
    resumeShortcuts.hidden = !isChartView();
    resumeShortcuts.disabled = busy || !app.querySelector(".chart-scroll");
    resumeShortcuts.textContent = busy ? "键盘控制：载入中" : !shortcutsEnabled.checked ? "键盘控制：未启用"
      : mobileSidebar ? "返回图表键盘控制" : editor || group ? "继续图表键盘控制" : "键盘控制：已开启";
    resumeShortcuts.setAttribute("aria-pressed", String(shortcutsEnabled.checked));
  }
  resumeShortcuts.addEventListener("click", () => {
    shortcutsEnabled.checked = true;
    if (mobileSidebar) closeMobileSidebar(false);
    focusChart(); updateShortcutState(); queuePreferenceSave();
  });
  for (const type of ["focusin", "focusout", "change"]) document.addEventListener(type, () => queueMicrotask(updateShortcutState));
  new MutationObserver(updateShortcutState).observe(app, { attributes: true, attributeFilter: ["aria-busy", "hidden"], childList: true });
  document.addEventListener("change", event => {
    if (event.target !== pointerSelect || !event.target.matches("select")) return;
    const origin = pointerSelect;
    pointerSelect = null;
    focusChart(origin);
  });
  document.addEventListener("keyup", event => {
    if (!shortcutsEnabled.checked || event.key !== "Enter" || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.matches("select:not([multiple])")) focusChart(event.target);
  });
  function mountLayoutControls() {
    const comparison = activeView === "comparison" ? document.getElementById("stock-comparison") : null;
    const target = isChartView() ? app.querySelector(".layout-controls-mount") : comparison?.querySelector(".layout-controls-mount");
    (target || layoutControlsHome).append(layoutControls);
    (isChartView() && app.querySelector(".view-switch-mount") || comparison?.querySelector(".view-switch-mount") || layoutControlsHome).append(viewSwitch);
    (isChartView() && app.querySelector(".header-utilities-mount") || comparison?.querySelector(".header-utilities-mount") || layoutControlsHome).append(headerUtilities);
    headerUtilities.open = window.innerWidth > 760;
    layoutControlsHome.hidden = Boolean(target);
    document.getElementById("fallback-period-label").hidden = !isChartView() && activeView !== "comparison";
    syncCycleControls();
  }
  function selectToolTab(tab, focus = false) {
    activeToolTab = (["references", "information"].includes(tab) && (isChartView() || activeView === "comparison")) ? tab : "primary";
    document.getElementById("primary-tools").hidden = activeToolTab !== "primary";
    document.getElementById("chart-reference-markers").hidden = activeToolTab !== "references";
    document.getElementById("chart-information").hidden = activeToolTab !== "information";
    if (activeView === "comparison" && activeToolTab === "information") stockComparison?.syncInformation();
    for (const button of document.querySelectorAll("[data-tool-tab]")) {
      const selected = button.dataset.toolTab === activeToolTab;
      button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1;
    }
    for (const button of document.querySelectorAll('#chart-indicators .indicator-strip [aria-pressed="true"]')) revealIndicatorButton(button);
    if (focus) document.querySelector(`[data-tool-tab="${activeToolTab}"]`).focus({ preventScroll: true });
  }
  document.querySelector(".tool-tabs").addEventListener("click", event => {
    const button = event.target.closest("[data-tool-tab]"); if (button) selectToolTab(button.dataset.toolTab);
  });
  document.querySelector(".tool-tabs").addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...document.querySelectorAll("[data-tool-tab]")].filter(button => !button.disabled).map(button => button.dataset.toolTab);
    const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : (tabs.indexOf(activeToolTab) + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
    selectToolTab(tabs[index], true);
  });
  const fallbackPeriod = document.getElementById("fallback-chart-period");
  for (const [value, label] of Object.entries(BASE_PERIODS)) fallbackPeriod.append(new Option(label, value));
  const cycleControls = document.createElement("div"); cycleControls.className = "cycle-controls";
  cycleControls.innerHTML = `<button type="button" class="btn chart-cycle-toggle" data-cycle-toggle role="switch" aria-label="涨跌段" aria-checked="false"><span class="cycle-toggle-indicator" aria-hidden="true"></span>涨跌段<span data-cycle-state></span></button><label data-cycle-options>方向依据<select data-cycle-basis aria-label="涨跌段方向依据">${Object.entries(CYCLE_BASES).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label><label data-price-scale-control>价格坐标<select data-price-scale aria-label="K线价格坐标"><option value="linear">普通K线</option><option value="log">对数K线</option></select></label>`;
  fallbackPeriod.parentElement.append(cycleControls);
  function syncCycleControls() {
    const enabled = timeframe === "cycle", base = selectedBasePeriod();
    cycleControls.hidden = !isChartView() && activeView !== "comparison";
    cycleControls.inert = app.getAttribute("aria-busy") === "true";
    const mount = activeView === "comparison" ? document.querySelector(".comparison-range-toolbar") : app.querySelector(".stock-view .range-toolbar");
    const periods = mount?.querySelector(".chart-period-options, .comparison-period-options");
    if (periods) periods.after(cycleControls); else fallbackPeriod.parentElement.append(cycleControls);
    cycleControls.querySelector("[data-cycle-toggle]").setAttribute("aria-checked", String(enabled));
    cycleControls.querySelector("[data-cycle-toggle]").title = PERIODS[base] + " · " + (enabled ? "关闭涨跌段，显示当前周期的普通K线" : "按当前周期合成涨跌段") + "；平盘并入前段，指标按段计数，尾段形成中";
    cycleControls.querySelector("[data-cycle-state]").textContent = enabled ? "开" : "关";
    for (const item of cycleControls.querySelectorAll("[data-cycle-options]")) item.hidden = !enabled;
    cycleControls.querySelector("[data-cycle-basis]").value = cycleBasis;
    cycleControls.querySelector("[data-price-scale]").value = priceScale;
    cycleControls.querySelector("[data-price-scale-control]").hidden = activeView === "comparison";
    fallbackPeriod.value = base;
  }
  cycleControls.addEventListener("change", event => {
    if (event.target.matches("[data-price-scale]")) {
      if (!["linear", "log"].includes(event.target.value)) return;
      priceScale = event.target.value;
      app.querySelector(".stock-view")?.syncPriceScale?.(); savePagePreferences();
      return;
    }
    cycleBasis = cycleControls.querySelector("[data-cycle-basis]").value;
    timeSelections.delete("cycle"); selected = selectionForPeriod("cycle");
    selectStock(activeKey, false, activeView !== "comparison", true); savePagePreferences();
  });
  fallbackPeriod.value = timeframe;
  function setTimeframe(next) {
    if (next !== timeframe) {
      requestedWindows.set(timeframe, sharedWindowDays);
      sharedWindowBars ??= sharedWindowDays * barsPerWindowUnit(timeframe);
      sharedWindowDays = Math.max(1, Math.min(next === "cycle" ? MAX_DAILY_HISTORY * 48 : MAX_DAILY_HISTORY, Math.round(sharedWindowBars / barsPerWindowUnit(next))));
    }
    if (next === "cycle" && timeframe !== "cycle") { cycleBasePeriod = timeframe; timeSelections.delete("cycle"); }
    timeframe = next; selected = selectionForPeriod(next); syncCycleControls();
    requestedWindows.set(next, sharedWindowDays);
    fallbackPeriod.value = selectedBasePeriod();
  }
  function changeTimeframe(next) {
    if (!Object.hasOwn(BASE_PERIODS, next) || next === selectedBasePeriod() || !activeKey) return;
    if (timeframe === "cycle") {
      cycleBasePeriod = next; timeSelections.delete("cycle"); selected = selectionForPeriod("cycle"); syncCycleControls();
    } else setTimeframe(next);
    renderChartSettings(false);
    chartStatisticsMarkers?.contextChanged();
    return selectStock(activeKey, false, activeView !== "comparison", true);
  }
  cycleControls.querySelector("[data-cycle-toggle]").addEventListener("click", event => {
    if (!activeKey) return;
    const button = event.currentTarget, keyboard = event.detail === 0;
    setTimeframe(timeframe === "cycle" ? cycleBasePeriod : "cycle");
    renderChartSettings(false); chartStatisticsMarkers?.contextChanged();
    Promise.resolve(selectStock(activeKey, false, activeView !== "comparison", true)).then(() => {
      if (keyboard && !mobileSidebar && !document.querySelector("dialog[open]")) button.focus({ preventScroll: true });
      else focusChart(button);
    });
  });
  fallbackPeriod.addEventListener("change", event => {
    const fromPointer = pointerSelect === fallbackPeriod, origin = document.activeElement;
    pointerSelect = null;
    const next = event.target.value;
    Promise.resolve(changeTimeframe(next)).then(() => { if (fromPointer && selectedBasePeriod() === next) focusChart(origin); });
  });
  function renderLayout() {
    headerUtilities.open = window.innerWidth > 760;
    const visible = narrowLayout ? { left: mobileSidebar === "left", right: mobileSidebar === "right" } : sidebarVisibility;
    document.getElementById("stock-navigation").hidden = !visible.left;
    document.getElementById("chart-tools").hidden = !visible.right;
    if (visible.right) for (const button of document.querySelectorAll('#chart-indicators .indicator-strip [aria-pressed="true"]')) revealIndicatorButton(button);
    document.querySelector(".layout").classList.toggle("left-hidden", !visible.left);
    document.querySelector(".workspace-grid").classList.toggle("right-hidden", !visible.right);
    document.querySelector(".workspace-content").inert = Boolean(mobileSidebar);
    document.body.classList.toggle("sidebar-open", Boolean(mobileSidebar));
    document.getElementById("sidebar-backdrop").hidden = !mobileSidebar;
    for (const [side, label] of [["left", "左侧栏"], ["right", "右侧栏"]]) {
      const button = document.getElementById("toggle-" + side + "-sidebar");
      button.setAttribute("aria-pressed", String(visible[side]));
      button.setAttribute("aria-expanded", String(visible[side]));
      button.title = (visible[side] ? "隐藏" : "显示") + label + (side === "left" ? "（L、/）" : "（S）");
      button.setAttribute("aria-keyshortcuts", side === "left" ? "L /" : "S");
      const panel = document.getElementById(side === "left" ? "stock-navigation" : "chart-tools");
      if (narrowLayout && visible[side]) { panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "true"); }
      else { panel.removeAttribute("role"); panel.removeAttribute("aria-modal"); }
    }
    app.querySelector(".stock-view")?.syncVisibility?.();
  }
  function closeMobileSidebar(restoreFocus = true) {
    const side = mobileSidebar;
    if (!side) return;
    mobileSidebar = null;
    renderLayout();
    if (restoreFocus) document.getElementById("toggle-" + side + "-sidebar").focus({ preventScroll: true });
  }
  function closeStockNavigation() {
    if (narrowLayout) { if (mobileSidebar === "left") closeMobileSidebar(); return; }
    if (!sidebarVisibility.left) return;
    toggleSidebar("left");
    document.getElementById("toggle-left-sidebar").focus({ preventScroll: true });
  }
  function openMobileSidebar(side) {
    mobileSidebar = side;
    renderLayout();
    document.querySelector(`[data-close-sidebar="${side}"]`).focus({ preventScroll: true });
  }
  function toggleSidebar(side, focusSearch = false) {
    if (activeView === "comparison" && document.fullscreenElement) {
      document.exitFullscreen().then(() => toggleSidebar(side, focusSearch), () => {});
      return;
    }
    if (narrowLayout) {
      if (mobileSidebar === side) closeMobileSidebar(); else openMobileSidebar(side);
      if (focusSearch && mobileSidebar === "left") { search.focus(); search.select(); }
      return;
    }
    sidebarVisibility[side] = !sidebarVisibility[side];
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(sidebarVisibility)); } catch { /* Keep the current layout in memory. */ }
    renderLayout();
    if (focusSearch && side === "left" && sidebarVisibility.left) { search.focus(); search.select(); }
  }
  for (const side of ["left", "right"]) document.getElementById("toggle-" + side + "-sidebar").addEventListener("click", () => toggleSidebar(side));
  for (const button of document.querySelectorAll("[data-close-sidebar]")) button.addEventListener("click", () => {
    if (button.dataset.closeSidebar === "left") closeStockNavigation(); else closeMobileSidebar();
  });
  document.getElementById("sidebar-backdrop").addEventListener("click", () => closeMobileSidebar());
  window.addEventListener("resize", () => {
    const compact = window.innerWidth <= 760;
    if (compact !== compactHeader) {
      compactHeader = compact;
      headerUtilities.open = !compact;
    }
    const narrow = window.innerWidth <= 1100;
    if (narrow !== narrowLayout) {
      closeMobileSidebar();
      narrowLayout = narrow;
      renderLayout();
    }
    app.querySelector(".stock-view")?.syncReferenceMarkers?.();
  });
  renderLayout();
  const FAVORITES_KEY = "kline30.favorites.v1";
  const CATEGORY_NAMES = { all: "全部", favorites: "自选", industry: "行业", concept: "概念", board: "板块", style: "风格", industryIndices: "行业指数", conceptIndices: "概念指数" };
  const groupSearch = document.getElementById("group-search");
  const groupSelect = document.getElementById("stock-group");
  let category = "all";
  let groups = { industry: [], concept: [], board: [], style: [] };
  const groupSelections = new Map();
  let groupsState = "loading";
  let groupsError = "";
  let groupWarnings = {};
  let tdxWatchlist = [];
  let favorites = new Set();
  let favoritesInitialized = false;
  let groupsVersion = 0;
  function industryForStock(key) { return indicators.resolveIndustry(groups.industry, key); }
  function industryStatus(key) {
    if (isIndexKey(key)) return instrumentLabel(instrumentForKey(key)) + "：" + (instrumentForKey(key)?.name || "读取中…");
    if (groupsState === "loading") return "所属行业：加载中…";
    if (groupsState === "error" || groupWarnings.industry?.length) return "所属行业：读取失败";
    return "所属行业：" + (industryForStock(key)?.name || "未分类");
  }
  const PAGE_PREFERENCES_KEY = "kline30.page-preferences.v1";
  let preferencesReady = false;
  let preferenceSaveQueued = false;
  function restorePagePreferences() {
    try {
      const value = JSON.parse(localStorage.getItem(PAGE_PREFERENCES_KEY));
      if (value?.version !== 1) return;
      if (/^\d{6}$/.test(value.stock) || isIndexKey(value.stock)) activeKey = value.stock;
      if (["qfq", "hfq", "none"].includes(value.adjustment)) adjustment = value.adjustment;
      if (Object.hasOwn(PERIODS, value.cycleBasePeriod) && value.cycleBasePeriod !== "cycle") cycleBasePeriod = value.cycleBasePeriod;
      if (Object.hasOwn(CYCLE_BASES, value.cycleBasis)) cycleBasis = value.cycleBasis;
      if (["linear", "log"].includes(value.priceScale)) priceScale = value.priceScale;
      if (Object.hasOwn(PERIODS, value.period)) {
        const base = value.period === "cycle" ? cycleBasePeriod : value.period;
        if (savedCycleEnabled(value)) { cycleBasePeriod = base; timeframe = "cycle"; }
        else timeframe = base;
      }
      if (["chart", "statistics", "trading", "comparison"].includes(value.view)) activeView = value.view;
      if (/^\d{6}$/.test(value.comparisonStock) || isIndexKey(value.comparisonStock)) comparisonStockKey = value.comparisonStock;
      if (Array.isArray(value.comparisonAddedStocks)) {
        for (const key of value.comparisonAddedStocks) if (typeof key === "string" && (/^\d{6}$/.test(key) || isIndexKey(key))) comparisonAddedStocks.add(key);
      }
      if (value.comparisonFilter !== undefined) {
        try { savedComparisonFilter = window.ComparisonFilter.validate(value.comparisonFilter, TODAY); } catch { /* Invalid saved filtering starts disabled. */ }
      }
      if (typeof value.tradingChartExpanded === "boolean") tradingChartExpanded = value.tradingChartExpanded;
      if (value.timeSelections && typeof value.timeSelections === "object") {
        for (const [period, slots] of Object.entries(value.timeSelections)) {
          if (Object.hasOwn(PERIODS, period) && Array.isArray(slots) && slots.every(slot => timesForPeriod(period).includes(slot))) timeSelections.set(period, new Set(slots));
        }
      }
      if (value.windows && typeof value.windows === "object") {
        for (const [period, days] of Object.entries(value.windows)) if (Object.hasOwn(PERIODS, period) && Number.isInteger(days) && days >= 1 && days <= (period === "cycle" ? MAX_DAILY_HISTORY * 48 : MAX_DAILY_HISTORY)) requestedWindows.set(period, days);
      }
      selected = selectionForPeriod(timeframe);
      sharedWindowDays = requestedWindows.get(timeframe) || DEFAULT_WINDOW_DAYS; syncCycleControls();
      if (Number.isInteger(value.windowBars) && value.windowBars >= 1 && value.windowBars <= MAX_DAILY_HISTORY * 48) sharedWindowBars = value.windowBars;
      if (value.year === YEAR && Array.isArray(value.positions)) {
        for (const [key, position] of value.positions.slice(-100).filter(entry => Array.isArray(entry) && entry.length === 2)) {
          if (!/^(\d{6}|index-(sh|sz|bj)-\d{6}):(qfq|hfq|none):(5|15|30|60|120|day|week|month|cycle-(5|15|30|60|120|day|week|month)-(close|body|low|high|open))$/.test(key) || !position || typeof position !== "object") continue;
          const date = position.anchorStart;
          const cyclePosition = key.includes(":cycle-");
          const dateOnly = typeof date === "string" ? date.slice(0, 10) : "";
          if (typeof date !== "string" || (!/(day|week|month)$/.test(key) && !cyclePosition && !date.startsWith(YEAR + "-"))
            || !(cyclePosition ? /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/).test(date) || dateOnly > TODAY
            || !Number.isFinite(Date.parse(dateOnly)) || new Date(dateOnly + "T00:00:00Z").toISOString().slice(0, 10) !== dateOnly) continue;
          viewStates.set(key, { anchorStart: date, dailyComparison: position.dailyComparison,
            analysis: ["daily", "gaps", "slots"].includes(position.analysis) ? position.analysis : "daily" });
        }
      }
      const filters = value.filters;
      if (filters && typeof filters === "object") {
        if (Object.hasOwn(CATEGORY_NAMES, filters.category)) category = filters.category;
        if (["all", "sh", "sz", "bj"].includes(filters.market)) market = filters.market;
        if (typeof filters.search === "string") search.value = filters.search.slice(0, 200);
        if (typeof filters.groupSearch === "string") groupSearch.value = filters.groupSearch.slice(0, 200);
        if (filters.groups && typeof filters.groups === "object") {
          for (const [kind, id] of Object.entries(filters.groups)) if (Object.hasOwn(groups, kind) && typeof id === "string") groupSelections.set(kind, id);
        }
      }
      adjustmentSelect.value = adjustment; fallbackPeriod.value = timeframe; syncCycleControls();
      for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === category));
      for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === market));
    } catch { /* Invalid or unavailable saved settings keep valid defaults. */ }
  }
  function savePagePreferences() {
    if (!preferencesReady) return;
    requestedWindows.set(timeframe, sharedWindowDays);
    const key = stockCacheKey(), state = views.get(key)?.captureState?.();
    if (state) { viewStates.delete(key); viewStates.set(key, state); }
    try {
      localStorage.setItem(PAGE_PREFERENCES_KEY, JSON.stringify({ version: 1, year: YEAR, stock: activeKey, adjustment, period: selectedBasePeriod(), cycleEnabled: timeframe === "cycle", view: activeView,
        tradingChartExpanded, cycleBasePeriod, cycleBasis, priceScale,
        comparisonStock: stockComparison?.getHighlighted() || comparisonStockKey,
        comparisonAddedStocks: [...comparisonAddedStocks],
        comparisonFilter: comparisonFilter?.capture() || savedComparisonFilter || window.ComparisonFilter.defaults(),
        timeSelections: Object.fromEntries([...timeSelections].map(([period, slots]) => [period, [...slots]])),
        windows: Object.fromEntries(requestedWindows), windowBars: sharedWindowBars, positions: [...viewStates].slice(-100),
        filters: { category, market, search: search.value, groupSearch: groupSearch.value, groups: Object.fromEntries(groupSelections) } }));
    } catch { /* Keep settings usable when browser storage is unavailable. */ }
  }
  function queuePreferenceSave() {
    if (!preferencesReady || preferenceSaveQueued) return;
    preferenceSaveQueued = true;
    queueMicrotask(() => { preferenceSaveQueued = false; savePagePreferences(); });
  }
  restorePagePreferences();

  const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const direction = value => value > 0 ? "up" : value < 0 ? "down" : "flat";
  const signed = value => (value > 0 ? "+" : "") + (Math.abs(value) < .005 ? 0 : value).toFixed(2);
  const markerSourceText = source => source.name + " " + signed(source.change) + "%"
    + (Number.isFinite(source.amplitude) ? " · 振幅 " + source.amplitude.toFixed(2) + "%" : "")
    + (source.reasons?.length ? "（" + source.reasons.map(key => ({ up: "上涨", down: "下跌", amplitude: "振幅" })[key]).join("、") + "触发）" : "")
    + (source.top ? ` · Top ${source.top.percent}%：` + Object.entries(source.top.rankings).map(([key, stats]) =>
      `${({ up: "上涨", down: "下跌", amplitude: "振幅" })[key]} 保留${stats.retained}/${stats.total} · 截止${stats.cutoff.toFixed(2)}%`).join(" / ")
      : source.thresholds ? " · 阈值：" + Object.entries(source.thresholds).filter(([, value]) => value !== null)
      .map(([key, value]) => ({ up: "上涨", down: "下跌", amplitude: "振幅" })[key] + " > " + value + "%").join(" / ") : "");
  const percent = value => value === null ? "—" : value.toFixed(2) + "%";
  const normalizeSearch = text => String(text).normalize("NFKC").toLowerCase().replaceAll("ü", "v").replace(/[\s'’\-]+/g, "");
  const matchesSearch = (texts, query) => texts.some(text => normalizeSearch(text).includes(query));
  const COLOR_LEVELS = [0, 1, 3, 5, 10, 20];
  const PRICE_COLORS = {
    up: ["#f6b8bd", "#f3959e", "#ee6d79", "#dd4b5c", "#bd273c", "#951f35"],
    down: ["#a8e6ca", "#84d9b4", "#58c994", "#36b57a", "#238956", "#17653f"]
  };
  const AMPLITUDE_COLORS = {
    up: ["#ffe0ad", "#ffd08a", "#ffbd61", "#efa43b", "#c78020", "#965b12"],
    down: ["#c7dcff", "#a4c8ff", "#77aaff", "#548de0", "#3567b5", "#244a87"],
    flat: ["#e6d8ff", "#d4bbfa", "#be99ef", "#a77ddc", "#8258b5", "#603d89"]
  };
  const OPENING_TREND_COLORS = { highUp: PRICE_COLORS.up, lowDown: PRICE_COLORS.down,
    highDown: AMPLITUDE_COLORS.up, lowUp: AMPLITUDE_COLORS.down };
  function returnColor(change, side = change > 0 ? "up" : "down", palettes = PRICE_COLORS) {
    const magnitude = Math.min(20, Math.abs(change));
    const upper = Math.max(1, COLOR_LEVELS.findIndex(level => level >= magnitude));
    const fraction = (magnitude - COLOR_LEVELS[upper - 1]) / (COLOR_LEVELS[upper] - COLOR_LEVELS[upper - 1]);
    const rgb = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    const palette = palettes[side];
    const lowerColor = rgb(palette[upper - 1]), upperColor = rgb(palette[upper]);
    return "#" + lowerColor.map((channel, i) => Math.round(channel + (upperColor[i] - channel) * fraction).toString(16).padStart(2, "0")).join("");
  }
  function colorReferenceChange(price, reference) {
    const current = Object.hasOwn(reference, "comparisonValue") ? reference.comparisonValue : price;
    return reference.value === null || current === null ? null : (current / reference.value - 1) * 100;
  }
  function colorReferenceColor(price, reference) {
    if (Object.hasOwn(reference, "trend")) return !reference.highlighted ? "#91a1b8"
      : returnColor(reference.walkChange, reference.trend, OPENING_TREND_COLORS);
    const change = colorReferenceChange(price, reference);
    return change === null || change === 0 ? "#91a1b8" : returnColor(change);
  }
  const amplitudeOnly = source => Array.isArray(source?.reasons) && source.reasons.includes("amplitude")
    && !source.reasons.includes("up") && !source.reasons.includes("down");
  const markerColorValue = source => amplitudeOnly(source) ? source.amplitude : source?.change;
  function markerSourceColor(source) {
    const value = markerColorValue(source);
    if (!Number.isFinite(value)) return "#91a1b8";
    if (amplitudeOnly(source)) {
      return Number.isFinite(source.change) ? returnColor(value, direction(source.change), AMPLITUDE_COLORS) : "#91a1b8";
    }
    return value === 0 ? "#91a1b8" : returnColor(value);
  }
  function markerColorSource(marker) {
    const valid = marker.sources.filter(source => Number.isFinite(markerColorValue(source)));
    const priceTriggers = valid.filter(source => !amplitudeOnly(source));
    return (priceTriggers.length ? priceTriggers : valid).reduce((strongest, source) => {
      const magnitude = Math.abs(markerColorValue(source)), previous = strongest ? Math.abs(markerColorValue(strongest)) : -1;
      if (magnitude > previous || (magnitude === previous && String(source.boardId) < String(strongest.boardId))) return source;
      return strongest;
    }, null);
  }
  const markerColorBasis = source => source ? "线色依据：" + source.name
    + (amplitudeOnly(source) ? " 仅振幅达标 · 振幅 " + source.amplitude.toFixed(2) + "% · 当日"
      + (Number.isFinite(source.change) ? ({ up: "上涨（橙色）", down: "下跌（蓝色）", flat: "平盘（紫色）" })[direction(source.change)] + " " + signed(source.change) + "%" : "涨跌数据缺失（灰色）")
      : " " + signed(source.change) + "%") : "缺少有效幅度，使用灰色";
  function referenceMarkerLayers(marker) {
    return ["index", "industry"].flatMap(sourceType => {
      const sources = marker.sources.filter(source => (source.sourceType === "industry" ? "industry" : "index") === sourceType);
      return sources.length ? [{ sourceType, source: markerColorSource({ sources }) }] : [];
    });
  }
  const referenceLayerBasis = layer => (layer.sourceType === "industry" ? "行业标记" : "指数标记") + " · " + markerColorBasis(layer.source);
  const referenceMarkerBasis = marker => referenceMarkerLayers(marker).map(referenceLayerBasis).join("；");
  function referenceMarkerForDate(date, period, periodStarts = {}, cycles = {}) {
    if (period === "cycle") {
      const interval = cycles[date];
      if (!interval) return null;
      const sources = [...referenceMarkers].filter(([day]) => (interval.labelStart || interval.start) <= day + " 15:00" && day + " 15:00" <= interval.end)
        .flatMap(([day, marker]) => marker.sources.map(source => ({ ...source, originalDate: day, name: source.name + "（" + day.slice(5) + "）" })));
      return sources.length ? { date, sources } : null;
    }
    if (period !== "week" && period !== "month") return referenceMarkers.get(date);
    const start = periodStarts[date] || date;
    const sources = [...referenceMarkers].filter(([day]) => day >= start && day <= date).flatMap(([day, marker]) =>
      marker.sources.map(source => ({ ...source, name: source.name + "（" + day.slice(5) + "）" })));
    return sources.length ? { date, sources } : null;
  }
  function referenceMarkersForDates(stock, period, dates) {
    return [...new Set(dates)].flatMap(date => {
      const marker = referenceMarkerForDate(date, period, stock.periodStarts, stock.cycles); if (!marker) return [];
      return referenceMarkerLayers(marker).map(layer => ({ date, boardId: layer.source?.boardId, sourceType: layer.sourceType, change: layer.source?.change, up: layer.source?.change > 0,
        color: markerSourceColor(layer.source), title: date + " · " + marker.sources.map(markerSourceText).join("；") + " · " + referenceLayerBasis(layer) }));
    });
  }
  function comparisonMarkers(context, highlighted, information) {
    const view = app.querySelector(".stock-view"), stock = view?.stockData;
    if (!stock || stock.key !== context.stockKey || view.getComparisonContext().period !== context.period) return [];
    const dates = new Map(); context.timeline.forEach((at, index) => { const date = context.period === "cycle" ? at : at.slice(0, 10); if (!dates.has(date)) dates.set(date, index); });
    const markers = referenceMarkersForDates(stock, context.period, [...dates.keys()]).map(marker => ({ ...marker, index: dates.get(marker.date),
      kind: marker.sourceType, style: indicators.markerStyleFor(chartSettings, marker.sourceType) }));
    if (information?.key === highlighted) {
      const bars = (context.fullTimeline || context.timeline).map(at => information.byAt.get(at) || null);
      markers.push(...(stockEventMarkers?.getMarkers(highlighted, bars) || []).map(marker => ({ ...marker,
        index: context.timeline.indexOf(marker.at), title: `个股事件 ${information.name} ${highlighted}：` + marker.title })).filter(marker => marker.index >= 0));
    }
    const settings = chartStatisticsMarkers?.getSettings();
    if (!settings?.enabled) return markers;
    for (const style of chartStatisticsMarkers.selectWindow(context.timeline, context.period)) {
      markers.push({ ...style, style: style.rate === 0 ? "line" : indicators.markerStyleFor(chartSettings, style.kind),
        title: chartStatisticsMarkers.lines(style.point).join(" · ") });
    }
    return markers;
  }
  function comparisonMarkerShape(marker, options) {
    if (marker.kind === "stockEvent") return indicators.eventShape(marker.style, { ...options,
      x: options.x + (marker.up ? -1 : 1) * Math.min(4, options.slotWidth * .2),
      y: marker.up ? options.bottom - 12 : options.top + 12, size: 6, up: marker.up, color: marker.color });
    if (["index", "industry"].includes(marker.kind)) return indicators.referenceEventShape(marker.style, { ...options,
      boardId: marker.boardId, change: marker.change, color: marker.color, up: marker.up, sourceType: marker.kind });
    const layout = chartStatisticsMarkers.markerLayout(marker, marker.style, options.slotWidth);
    const x = options.x + layout.offset;
    if (marker.style === "line") {
      const span = indicators.signedMarkerSpan(marker.rate, { ...options, zeroHeight: 2 });
      return span ? { tag: "line", attrs: { x1: x, x2: x, y1: span.top, y2: span.bottom, stroke: marker.color,
        "stroke-width": layout.width, "stroke-dasharray": "2,3", "stroke-opacity": .75 } } : null;
    }
    const size = layout.size;
    return indicators.eventShape(marker.style, { ...options, x, size, y: marker.rate > 0 ? options.bottom - size - 2 : options.top + size + 2,
      up: marker.rate > 0, color: marker.color, value: marker.rate });
  }
  function fmtVol(value) {
    if (value >= 1e8) return (value / 1e8).toFixed(2) + "亿";
    if (value >= 1e4) return (value / 1e4).toFixed(2) + "万";
    return Math.round(value).toLocaleString("zh-CN");
  }
  function fmtAmount(value) {
    return value >= 1e4 ? fmtVol(value) : value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function recordDepthSwatch(period, types = Object.keys(indicators.recordTypes)) {
    const shownTypes = types.length ? types : Object.keys(indicators.recordTypes);
    return `<i class="record-depth-swatch" aria-hidden="true" style="grid-template-columns:repeat(${shownTypes.length},1fr)">${shownTypes.map(type =>
      `<b style="background:${indicators.recordTypes[type].color};opacity:${indicators.recordOpacity(period)}"></b>`).join("")}</i>`;
  }

  const requestClient = window.KlineRequests.createClient({ base: API_BASE });
  async function requestData(path, options = {}) {
    try {
      const data = await requestClient.request(path, options);
      if (options.responseKind !== "blob") window.KlineDataStatus?.observe(path, data);
      return data;
    } catch (error) { window.KlineDataStatus?.fail(path, error); throw error; }
  }

  function normalizeData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("行情数据格式不正确。请检查数据文件后重试。");
    return Object.entries(data).map(([key, stock]) => {
      if (!stock || typeof stock.name !== "string" || typeof stock.code !== "string" || !Array.isArray(stock.bars)) {
        throw new Error("股票 " + key + " 的数据格式不正确。");
      }
      const period = stock.meta?.period || "30";
      if (!Object.hasOwn(PERIODS, period)) throw new Error("股票行情周期无效。");
      const periodTimes = timesForPeriod(period);
      const readBars = (values, times) => values.map(b => {
        if (!Array.isArray(b) || b.length < 7 || !/^\d{4}-\d{2}-\d{2}$/.test(b[0]) || !times.includes(b[1]) ||
            !b.slice(2, 7).every(Number.isFinite) || b.slice(2, 6).some(v => v <= 0) || b[6] < 0) {
          throw new Error(stock.name + " 存在无效的K线数据。请检查后重试。");
        }
        const baseline = stock.previousCloses?.[b[0]];
        const priorPeriod = stock.previousCloses?.[["week", "month"].includes(period) ? stock.periodStarts?.[b[0]] : b[0]];
        return { date: b[0], time: b[1], o: b[2], h: b[3], l: b[4], c: b[5], v: b[6],
          amount: Number.isFinite(b[7]) && b[7] >= 0 ? b[7] : null,
          previousClose: Number.isFinite(baseline?.close) && baseline.close > 0 ? baseline.close : null,
          previousCloseDate: baseline?.date || null,
          previousPeriodClose: Number.isFinite(priorPeriod?.close) && priorPeriod.close > 0 ? priorPeriod.close : null,
          previousPeriodCloseDate: priorPeriod?.date || null,
          previousPeriodOpen: ["week", "month", "cycle"].includes(period) ? null : priorPeriod?.open ?? null,
          previousPeriodHigh: ["week", "month", "cycle"].includes(period) ? null : priorPeriod?.high ?? null,
          previousPeriodLow: ["week", "month", "cycle"].includes(period) ? null : priorPeriod?.low ?? null,
          previousLow: Number.isFinite(baseline?.low) && baseline.low > 0 ? baseline.low : null,
          previousHigh: Number.isFinite(baseline?.high) && baseline.high > 0 ? baseline.high : null,
          previousOpen: Number.isFinite(baseline?.open) && baseline.open > 0 ? baseline.open : null };
      }).filter(b => (["day", "week", "month"].includes(period === "cycle" ? stock.meta.basePeriod : period) || b.date >= YEAR + "-01-01") && b.date <= TODAY)
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      const historyDays = Number.isInteger(stock.meta?.historyDays) && stock.meta.historyDays >= 1 && stock.meta.historyDays <= MAX_DAILY_HISTORY ? stock.meta.historyDays : 480;
      const observed = readBars(stock.bars, periodTimes), bars = period === "day" ? observed.slice(-historyDays) : observed;
      bars.forEach((bar, i) => {
        bar.i = i;
        if (period === "cycle") {
          bar.cycle = stock.cycles?.[bar.date + " " + bar.time];
          bar.previousPeriodClose = bar.cycle && Object.hasOwn(bar.cycle, "previousClose") ? bar.cycle.previousClose : i ? bars[i - 1].c : null;
          bar.previousPeriodCloseDate = bar.cycle?.previousEnd?.slice(0, 10) || (i ? bars[i - 1].date : null);
        }
        if (i && ["week", "month", "cycle"].includes(period)) {
          bar.previousPeriodOpen = bars[i - 1].o;
          bar.previousPeriodHigh = bars[i - 1].h;
          bar.previousPeriodLow = bars[i - 1].l;
        }
        if (i && ["week", "month"].includes(period)) {
          bar.previousPeriodClose = bars[i - 1].c;
          bar.previousPeriodCloseDate = bars[i - 1].date;
        }
      });
      const context = stock.signalContext;
      const contextDates = Array.isArray(context?.dates) ? context.dates : Array.isArray(stock.dailyBars) ? stock.dailyBars.map(bar => bar[0]) : [];
      const priorFiveReturns = context?.priorFiveReturns && typeof context.priorFiveReturns === "object" && !Array.isArray(context.priorFiveReturns)
        ? Object.fromEntries(Object.entries(context.priorFiveReturns).filter(([date]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= TODAY)
          .map(([date, value]) => [date, { returnPct: Number.isFinite(value?.returnPct) ? value.returnPct : null,
            reason: typeof value?.reason === "string" ? value.reason : null }])) : {};
      return { key, name: stock.name, code: stock.code, bars, meta: stock.meta,
        cycleContext: stock.cycleContext, cycles: stock.cycles || {},
        baseBars: Array.isArray(stock.baseBars) ? readBars(stock.baseBars, periodTimes).map((bar, i) => ({ ...bar, i, startDate: stock.basePeriodStarts?.[bar.date] || bar.date })) : null,
        dailyBars: Array.isArray(stock.dailyBars) ? readBars(stock.dailyBars, ["15:00"]) : null, periodStarts: stock.periodStarts || {},
        signalContext: { dates: contextDates.filter(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= TODAY), priorFiveReturns } };
    }).sort((a, b) => a.code.localeCompare(b.code));
  }

  // Bar returns use each bar's own open, so filtering never joins unrelated bars.
  function newSummary() {
    return { count: 0, up: 0, down: 0, totalVolume: 0, returnSum: 0, amplitudeSum: 0,
      high: -Infinity, low: Infinity, peak: 0, drawdown: 0 };
  }
  function addSummary(value, bar) {
    value.count++; value.up += bar.c > bar.o; value.down += bar.c < bar.o;
    value.totalVolume += bar.v; value.returnSum += (bar.c - bar.o) / bar.o * 100;
    value.amplitudeSum += (bar.h - bar.l) / bar.o * 100;
    value.high = Math.max(value.high, bar.h); value.low = Math.min(value.low, bar.l);
    value.peak = Math.max(value.peak, bar.c);
    value.drawdown = Math.max(value.drawdown, (value.peak - bar.c) / value.peak * 100);
  }
  function finishSummary(value) {
    return { ...value, flat: value.count - value.up - value.down,
      upRate: value.count ? value.up / value.count * 100 : null,
      avgReturn: value.count ? value.returnSum / value.count : null,
      avgAmplitude: value.count ? value.amplitudeSum / value.count : null,
      avgVolume: value.count ? value.totalVolume / value.count : null };
  }
  function summarize(bars) {
    const value = newSummary();
    for (const bar of bars) addSummary(value, bar);
    return finishSummary(value);
  }

  function findPriceGaps(bars, times = TIMES) {
    const gaps = [];
    for (let i = 1; i < bars.length; i++) {
      const previous = bars[i - 1], current = bars[i];
      const adjacent = previous.date === current.date
        ? times.indexOf(current.time) === times.indexOf(previous.time) + 1
        : previous.time === times[times.length - 1] && current.time === times[0];
      if (!adjacent) continue;
      const up = current.l > previous.h;
      const down = current.h < previous.l;
      if (!up && !down) continue;
      const lower = up ? previous.h : current.h;
      const upper = up ? current.l : previous.l;
      gaps.push({ i, date: current.date, time: current.time, direction: up ? "up" : "down",
        lower, upper, width: upper - lower, pct: (upper - lower) / (up ? previous.h : previous.l) * 100 });
    }
    return gaps;
  }

  // Stop at the selected window's end; historical views must not use later prices.
  function gapFillState(gap, bars, endIndex) {
    let remainingLower = gap.lower, remainingUpper = gap.upper;
    let filledAt = null;
    for (let i = gap.i + 1; i <= endIndex; i++) {
      const bar = bars[i];
      if (gap.direction === "up") remainingUpper = Math.max(gap.lower, Math.min(remainingUpper, bar.l));
      else remainingLower = Math.min(gap.upper, Math.max(remainingLower, bar.h));
      if (remainingUpper <= remainingLower) { filledAt = bar; break; }
    }
    const fillPct = Math.max(0, Math.min(100, (1 - (remainingUpper - remainingLower) / gap.width) * 100));
    return { remainingLower, remainingUpper, filledAt, fillPct,
      status: filledAt ? "filled" : fillPct > 0 ? "partial" : "open" };
  }

  function metric(label, value, detail, tone = "", className = "metric") {
    return `<div class="${className}"><span class="metric-label">${label}</span><strong class="metric-value ${tone}">${value}</strong><span class="metric-detail">${detail}</span></div>`;
  }

  function baseFilteredStocks() {
    if (isIndexCategory(category)) return indexListForCategory(category).filter(index => market === "all" || index.exchange === market);
    const group = currentGroup();
    const byKey = new Map(stocks.map(stock => [stock.key, stock]));
    const candidates = category === "favorites" ? [...favorites].map(key => byKey.get(key)).filter(Boolean) : stocks;
    return candidates.filter(stock => (market === "all" || stock.exchange === market) && (!group || group.members.has(stock.key)));
  }

  function filteredStocks() {
    const query = normalizeSearch(search.value);
    const universe = isIndexCategory(category) ? indexListForCategory(category) : stocks;
    const matches = query ? universe.filter(stock => matchesSearch([stock.name, stock.code, ...(stock.searchKeys || [])], query)) : baseFilteredStocks();
    if (activeView === "comparison" && comparisonFilter?.enabled()) {
      const scope = comparisonScope(), allowed = new Set(scope.stocks.map(stock => stock.key));
      const candidates = new Set(comparisonCandidates().stocks.map(stock => stock.key));
      return stockComparison.sortStocks(query ? matches.filter(stock => !candidates.has(stock.key) || allowed.has(stock.key)) : scope.stocks);
    }
    return activeView === "comparison" && stockComparison ? stockComparison.sortStocks(matches) : matches;
  }

  function baseScopeLabel() {
    return CATEGORY_NAMES[category] + (currentGroup() ? " / " + currentGroup().name : "")
      + (market === "all" ? "" : " / " + ({ sh: "沪市", sz: "深市", bj: "北市" })[market]);
  }

  function comparisonCandidates() {
    const base = baseFilteredStocks(), keys = new Set(base.map(stock => stock.key));
    const added = [...comparisonAddedStocks].map(instrumentForKey).filter(stock => stock && !keys.has(stock.key));
    const unit = [...base, ...added].some(stock => isIndexKey(stock.key)) ? "项" : "只";
    return { stocks: [...base, ...added], added, category: added.length ? "list" : category,
      label: baseScopeLabel() + (added.length ? " / 额外加入 " + added.length + " " + unit : "") };
  }
  function comparisonScope() {
    const source = comparisonCandidates();
    return activeView === "comparison" && comparisonFilter?.enabled() ? comparisonFilter.scope(source) : source;
  }

  function currentListScope() {
    if (activeView === "comparison") {
      const scope = comparisonScope();
      return { category: scope.category, codes: scope.stocks.filter(stock => !isIndexKey(stock.key)).map(stock => stock.key), label: scope.label };
    }
    if (isIndexCategory(category)) return { category: "all", codes: stocks.filter(stock => market === "all" || stock.exchange === market).map(stock => stock.key), label: "全部股票" };
    const searching = Boolean(normalizeSearch(search.value));
    return { category: searching ? "list" : category, codes: filteredStocks().map(stock => stock.key),
      label: searching ? "全市场搜索“" + search.value.trim() + "”" : baseScopeLabel() };
  }

  function selectComparisonStock(key) {
    if (!instrumentForKey(key)) return;
    if (!comparisonAddedStocks.has(key) && !baseFilteredStocks().some(stock => stock.key === key)) {
      comparisonAddedStocks.add(key);
      stockComparison.scopeChanged();
    }
    if (comparisonFilter?.enabled()) {
      comparisonScope();
      if (!comparisonFilter.select(key)) { queuePreferenceSave(); return; }
    }
    stockComparison.highlight(key);
    queuePreferenceSave();
  }

  const comparisonPicker = document.getElementById("comparison-add-dialog");
  const comparisonPickerSearch = document.getElementById("comparison-add-search");
  const comparisonPickerType = document.getElementById("comparison-add-type");
  let comparisonPickerPage = 0;
  function renderComparisonPicker() {
    if (!comparisonPicker?.open) return;
    const indexList = isIndexCategory(comparisonPickerType.value);
    const universe = indexList ? indexListForCategory(comparisonPickerType.value) : stocks;
    const query = normalizeSearch(comparisonPickerSearch.value);
    const matches = universe.filter(stock => !query || matchesSearch([stock.name, stock.code, ...(stock.searchKeys || [])], query));
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    comparisonPickerPage = Math.min(comparisonPickerPage, pages - 1);
    const base = new Set(baseFilteredStocks().map(stock => stock.key));
    const list = document.getElementById("comparison-add-results"); list.replaceChildren();
    for (const stock of matches.slice(comparisonPickerPage * PAGE_SIZE, (comparisonPickerPage + 1) * PAGE_SIZE)) {
      const row = document.createElement("div"); row.className = "comparison-picker-row";
      const identity = document.createElement("span"); identity.textContent = stock.name + " " + stock.code;
      const kind = document.createElement("small"); kind.textContent = instrumentLabel(stock);
      identity.append(kind);
      const button = document.createElement("button"); button.type = "button"; button.className = "btn";
      button.dataset.comparisonAddKey = stock.key; button.disabled = comparisonAddedStocks.has(stock.key);
      button.textContent = button.disabled ? "已加入" : base.has(stock.key) ? "保留对比" : "加入";
      button.setAttribute("aria-label", button.textContent + " " + stock.name + " " + stock.code);
      button.addEventListener("click", () => {
        comparisonAddedStocks.add(stock.key); selectComparisonStock(stock.key); filterNavigation(); renderComparisonPicker();
      });
      row.append(identity, button); list.append(row);
    }
    const status = document.getElementById("comparison-add-status");
    status.textContent = indexList && industryIndicesState === "loading" ? "正在读取指数目录…"
      : indexList && industryIndicesState === "error" ? "指数目录读取失败：" + industryIndicesError
      : matches.length ? matches.length + " 项 · " + (comparisonPickerPage + 1) + " / " + pages
      : query ? "没有匹配的对象" : "本地目录没有该类指数，请更新通达信板块数据。";
    const refresh = document.getElementById("comparison-add-refresh"); refresh.hidden = !indexList; refresh.disabled = industryIndicesState === "loading";
    document.getElementById("comparison-add-prev").disabled = comparisonPickerPage === 0;
    document.getElementById("comparison-add-next").disabled = comparisonPickerPage === pages - 1;
  }
  function openComparisonPicker() {
    comparisonPicker.showModal(); comparisonPickerPage = 0; comparisonPickerSearch.value = "";
    renderComparisonPicker(); comparisonPickerSearch.focus();
    if (industryIndicesState === "idle") loadIndustryIndices();
  }
  comparisonPickerSearch.addEventListener("input", () => { comparisonPickerPage = 0; renderComparisonPicker(); });
  comparisonPickerType.addEventListener("change", () => { comparisonPickerPage = 0; renderComparisonPicker(); });
  document.getElementById("comparison-add-close").addEventListener("click", () => comparisonPicker.close());
  document.getElementById("comparison-add-prev").addEventListener("click", () => { comparisonPickerPage--; renderComparisonPicker(); });
  document.getElementById("comparison-add-next").addEventListener("click", () => { comparisonPickerPage++; renderComparisonPicker(); });
  document.getElementById("comparison-add-refresh").addEventListener("click", loadIndustryIndices);

  function renderComparisonAdditions() {
    const panel = document.getElementById("comparison-added"), added = [...comparisonAddedStocks].map(instrumentForKey).filter(Boolean);
    panel.hidden = activeView !== "comparison" || !added.length;
    document.getElementById("comparison-added-count").textContent = "手动加入 " + added.length + " 项";
    const list = document.getElementById("comparison-added-list");
    list.replaceChildren();
    if (panel.hidden) return;
    for (const stock of added) {
      const row = document.createElement("div"); row.className = "comparison-added-row";
      const button = document.createElement("button"); button.type = "button"; button.className = "comparison-added-stock";
      button.dataset.comparisonAddedKey = stock.key;
      button.textContent = stock.name + " " + stock.code + " · " + instrumentLabel(stock);
      const filterReason = comparisonFilter?.reason(stock.key);
      if (filterReason) { button.textContent += " · 已过滤"; button.title = filterReason; row.dataset.filterResult = "excluded"; }
      button.setAttribute("aria-current", String(stock.key === comparisonStockKey));
      button.addEventListener("click", () => { selectComparisonStock(stock.key); closeStockNavigation(); });
      const remove = document.createElement("button"); remove.type = "button"; remove.className = "comparison-added-remove";
      remove.dataset.comparisonRemoveKey = stock.key; remove.textContent = "×";
      remove.setAttribute("aria-label", "移除额外加入的 " + stock.name + " " + stock.key);
      remove.addEventListener("click", () => { comparisonAddedStocks.delete(stock.key); filterNavigation(); queuePreferenceSave(); });
      row.append(button, remove); list.append(row);
    }
  }

  function currentGroup() {
    return groups[category]?.find(group => group.id === groupSelections.get(category));
  }

  function saveFavorites() {
    favoritesInitialized = true;
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify([...favorites]));
      document.getElementById("favorite-status").textContent = "";
    } catch {
      document.getElementById("favorite-status").textContent = "浏览器无法保存自选，本次页面仍可使用。";
    }
  }

  function toggleFavorite(key) {
    if (!stocks.some(stock => stock.key === key)) return;
    if (favorites.has(key)) favorites.delete(key); else favorites.add(key);
    saveFavorites();
    renderNavigation();
    stockList.querySelector(`[data-favorite-key="${key}"]`)?.focus({ preventScroll: true });
  }

  function updateFavoriteControls() {
    document.getElementById("favorites-count").textContent = stocks.filter(stock => favorites.has(stock.key)).length;
    const button = document.getElementById("favorite-current");
    const stock = stocks.find(stock => stock.key === activeKey);
    button.disabled = !stock;
    const indexOnly = activeView === "comparison" ? !comparisonScope().stocks.some(stock => !isIndexKey(stock.key)) : isIndexKey(activeKey);
    adjustmentSelect.disabled = indexOnly;
    adjustmentSelect.value = indexOnly ? "none" : adjustment;
    button.setAttribute("aria-pressed", String(favorites.has(activeKey)));
    button.textContent = favorites.has(activeKey) ? "★ 已自选" : "☆ 加入自选";
    button.setAttribute("aria-label", stock ? (favorites.has(activeKey) ? "移出自选 " : "加入自选 ") + stock.name : "加入自选");
  }

  function renderGroupControls() {
    const hasGroups = Object.hasOwn(groups, category);
    document.getElementById("group-panel").hidden = category === "all" || isIndexCategory(category);
    document.getElementById("group-picker").hidden = !hasGroups;
    document.getElementById("import-watchlist").hidden = category !== "favorites";
    document.getElementById("import-watchlist").disabled = groupsState !== "ready";
    document.getElementById("reload-groups").disabled = groupsState === "loading";
    document.getElementById("group-label").textContent = "选择" + CATEGORY_NAMES[category];
    groupSearch.placeholder = CATEGORY_NAMES[category] + "名称 / 拼音 / 首字母";
    groupSearch.disabled = groupSelect.disabled = groupsState !== "ready";
    if (hasGroups) {
      const query = normalizeSearch(groupSearch.value);
      const selectedId = groupSelections.get(category) || "";
      const matching = groups[category].filter(group => matchesSearch([group.name, group.section, ...(group.searchKeys || [])], query));
      const chosen = currentGroup();
      const rows = chosen && !matching.includes(chosen) ? [chosen, ...matching] : matching;
      groupSelect.replaceChildren(new Option(query && !matching.length ? "没有匹配分类" : "全部股票 · 请选择分类", ""));
      const sections = new Map();
      for (const group of rows) {
        if (!sections.has(group.section)) {
          const section = document.createElement("optgroup");
          section.label = group.section;
          sections.set(group.section, section);
          groupSelect.appendChild(section);
        }
        sections.get(group.section).appendChild(new Option(`${group.name}（${group.members.size}）`, group.id));
      }
      groupSelect.value = selectedId;
    }
    const chosen = currentGroup();
    let note = category === "favorites" ? "自选保存在此浏览器；导入时合并通达信自选。" : "通达信本地分类 · 选择分类筛选股票";
    if (chosen) note = chosen.section + " / " + chosen.name + " · " + chosen.members.size + " 只" + (chosen.limited ? " · 本地文件已达400条上限，成份可能不完整" : "");
    if (groupsState === "loading") note += " · 正在读取分类…";
    if (groupsState === "error") note += " · " + groupsError;
    const warnings = groupWarnings[category];
    if (Array.isArray(warnings) && warnings.length) note += " · " + warnings.join("；");
    document.getElementById("group-note").textContent = note;
  }

  async function loadGroups() {
    const version = ++groupsVersion;
    groupsState = "loading";
    for (const view of views.values()) view.syncIndustry?.();
    renderGroupControls();
    try {
      const payload = await requestData("/api/groups");
      if (version !== groupsVersion) return;
      const validCodes = new Set(stocks.map(stock => stock.key));
      const nextGroups = {};
      for (const kind of ["industry", "concept", "board", "style"]) {
        if (!Array.isArray(payload.groups?.[kind])) throw new Error("分类数据格式无效。");
        nextGroups[kind] = payload.groups[kind].map(group => {
          if (typeof group.id !== "string" || typeof group.name !== "string" || !Array.isArray(group.codes)) throw new Error("分类成份格式无效。");
          return { ...group, section: group.section || CATEGORY_NAMES[kind], members: new Set(group.codes.filter(code => validCodes.has(code))) };
        });
      }
      groups = nextGroups;
      groupWarnings = payload.meta?.warnings || {};
      tdxWatchlist = (Array.isArray(payload.watchlist) ? payload.watchlist : []).filter(code => validCodes.has(code));
      // An explicitly saved empty watchlist is a choice; do not reseed it.
      if (!favoritesInitialized && !groupWarnings.favorites?.length) {
        favorites = new Set(tdxWatchlist);
        saveFavorites();
      }
      for (const [kind, id] of groupSelections) {
        if (!groups[kind]?.some(group => group.id === id)) groupSelections.delete(kind);
      }
      groupsState = "ready";
      groupsError = "";
      renderNavigation();
    } catch (error) {
      if (version !== groupsVersion) return;
      groupsState = "error";
      groupsError = error.message;
    } finally {
      if (version === groupsVersion) {
        renderGroupControls();
        const stock = stocks.find(item => item.key === activeKey);
        if (stock) chartMarkers.setStockContext(stock, groups.industry.filter(group => group.members.has(stock.key)));
        for (const view of views.values()) view.syncIndustry?.();
      }
    }
  }

  async function loadIndustryIndices() {
    const version = ++industryIndicesVersion;
    industryIndicesState = "loading"; industryIndicesError = "";
    renderNavigation();
    try {
      const payload = await requestData("/api/board-indices");
      if (version !== industryIndicesVersion) return;
      if (!Array.isArray(payload.indices)) throw new Error("指数目录格式无效。");
      const indices = payload.indices.filter(index => ["行业", "行业（旧版）", "概念"].includes(index.category)).map(index => {
        if (!/^(sh|sz|bj):\d{6}$/.test(index.id) || typeof index.name !== "string" || typeof index.code !== "string"
          || !["sh", "sz", "bj"].includes(index.exchange)) throw new Error("指数目录格式无效。");
        return { ...index, key: "index-" + index.id.replace(":", "-"), boardId: index.id };
      });
      industryIndices = indices.filter(index => index.category !== "概念");
      conceptIndices = indices.filter(index => index.category === "概念");
      industryIndicesState = "ready";
    } catch (error) {
      if (version !== industryIndicesVersion) return;
      industryIndicesState = "error"; industryIndicesError = error.message;
    } finally { if (version === industryIndicesVersion) { renderNavigation(); renderComparisonPicker(); } }
  }

  function renderNavigation() {
    const matches = filteredStocks();
    const indexList = isIndexCategory(category), universe = indexList ? indexListForCategory(category) : stocks;
    const indexLabel = CATEGORY_NAMES[category];
    const counts = indexList ? universe.reduce((result, index) => { result[index.exchange]++; return result; }, { sh: 0, sz: 0, bj: 0 }) : stockMarketCounts;
    document.getElementById("market-counts").textContent = `沪 ${counts.sh ?? "—"} · 深 ${counts.sz ?? "—"} · 北 ${counts.bj ?? "—"}`;
    document.querySelector(".nav-heading h2").textContent = indexList ? indexLabel : "股票";
    stockList.setAttribute("aria-label", indexList ? "选择" + indexLabel : "选择股票");
    document.getElementById("industry-index-controls").hidden = !indexList;
    document.getElementById("reload-industry-indices").disabled = industryIndicesState === "loading";
    document.getElementById("industry-index-status").textContent = industryIndicesState === "loading" ? "正在读取" + indexLabel + "…"
      : industryIndicesState === "error" ? indexLabel + "读取失败：" + industryIndicesError : "通达信" + indexLabel + " · 原始点位 · " + (activeView === "comparison" ? "点击高亮对比" : "点击查看K线");
    document.querySelector('label[for="stock-search"]').textContent = indexList ? "搜索" + indexLabel : "搜索股票";
    search.title = indexList ? "搜索" + indexLabel + "名称、代码、拼音或首字母；↑/↓切换指数，回车确认后清空搜索。" : stockSearchTitle;
    document.querySelector(".list-caption > span:first-child").textContent = indexList ? indexLabel + " / 最新点位" : "股票 / 最新收盘";
    const searching = Boolean(normalizeSearch(search.value));
    const searchStatus = document.getElementById("stock-search-status");
    searchStatus.hidden = !searching;
    searchStatus.textContent = indexList ? indexLabel + "搜索 · 回车确认后清空搜索" : activeView === "comparison" ? "全市场搜索 · 选中范围外股票可加入对比 · 回车确认后清空搜索" : "全市场搜索 · 回车确认后清空搜索，恢复原筛选第一页";
    renderComparisonAdditions();
    const totalPages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(page, totalPages - 1);
    stockList.replaceChildren();
    for (const stock of matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = document.createElement("div");
      row.className = "stock-row" + (indexList ? " industry-index-row" + (category === "conceptIndices" ? " concept-index-row" : "") : "");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "stock-nav";
      button.dataset.key = stock.key;
      button.setAttribute("aria-label", (activeView === "comparison" ? "高亮" : "查看") + stock.name + " " + stock.code);
      button.setAttribute("aria-current", String(stock.key === (activeView === "comparison" ? comparisonStockKey : activeKey)));
      const summary = summaries.get(stockCacheKey(stock.key));
      const rank = activeView === "comparison" ? stockComparison?.getRanking(stock.key) : null;
      const change = activeView === "comparison" ? rank?.value : summary?.change;
      button.innerHTML = `<span class="nav-line"><strong>${escapeHTML(stock.name)}</strong><span class="nav-change ${direction(change)}" title="${escapeHTML(rank?.reason || "")}">${Number.isFinite(change) ? signed(change) + "%" : "—"}</span></span><span class="nav-line"><span>${escapeHTML(stock.code)}</span><span class="nav-price${summary ? "" : " unloaded"}">${summary ? summary.close.toFixed(2) : activeView === "comparison" ? "点击高亮" : "点击加载"}</span></span>`;
      button.addEventListener("click", () => {
        closeStockNavigation();
        if (activeView === "comparison") selectComparisonStock(stock.key);
        else selectStock(stock.key);
      });
      const favorite = document.createElement("button");
      favorite.type = "button";
      favorite.className = "favorite-toggle";
      favorite.dataset.favoriteKey = stock.key;
      favorite.textContent = favorites.has(stock.key) ? "★" : "☆";
      favorite.setAttribute("aria-pressed", String(favorites.has(stock.key)));
      favorite.title = (favorites.has(stock.key) ? "移出自选 " : "加入自选 ") + stock.name;
      favorite.setAttribute("aria-label", favorite.title + " " + stock.code);
      favorite.addEventListener("click", () => toggleFavorite(stock.key));
      row.append(button, favorite);
      if (indexList || isIndexKey(stock.key)) favorite.remove();
      stockList.appendChild(row);
    }
    const scopeTotal = activeView === "comparison" && comparisonFilter?.enabled() ? comparisonCandidates().stocks.length : universe.length;
    document.getElementById("stock-count").textContent = matches.length === scopeTotal ? scopeTotal : matches.length + "/" + scopeTotal;
    document.getElementById("search-empty").hidden = matches.length > 0 || (indexList ? industryIndicesState !== "ready" : !stocks.length);
    document.getElementById("search-empty").textContent = indexList ? searching ? "没有匹配的" + indexLabel : "本地目录没有符合筛选的" + indexLabel + "，请更新通达信板块数据。"
      : searching ? "全市场没有匹配的股票" : category === "favorites" && !favorites.size ? "暂无自选，点击股票旁的 ☆ 添加。" : "当前筛选下没有匹配的股票";
    document.getElementById("nav-page").textContent = (page + 1) + " / " + totalPages;
    document.getElementById("nav-prev").disabled = page === 0;
    document.getElementById("nav-next").disabled = page === totalPages - 1;
    document.getElementById("nav-pagination").hidden = !universe.length;
    updateFavoriteControls();
    marketStatistics?.scopeChanged();
    indicatorStatistics?.scopeChanged();
    stockComparison?.scopeChanged();
    chartStatisticsMarkers?.contextChanged();
  }

  function filterNavigation() {
    page = 0;
    renderNavigation();
    stockList.scrollTop = 0;
  }

  async function selectFromKeyboard(stock, index, options = {}) {
    if (!stock) return;
    page = Math.floor(index / PAGE_SIZE);
    if (activeView === "comparison") {
      selectComparisonStock(stock.key);
      if (!options.keepNavigationOpen) closeMobileSidebar();
      stockList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    await selectStock(stock.key, false, true, false, options);
    if (activeKey !== stock.key) return;
    stockList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function stepStock(step, options = {}) {
    const matches = filteredStocks();
    if (!matches.length) return;
    const current = matches.findIndex(stock => stock.key === (activeView === "comparison" ? comparisonStockKey : activeKey));
    const next = current < 0 ? (step > 0 ? 0 : matches.length - 1) : Math.max(0, Math.min(matches.length - 1, current + step));
    if (next !== current) selectFromKeyboard(matches[next], next, options);
  }

  function showView(view, { runAll = false, followComparisonSelection = true } = {}) {
    const comparisonKey = followComparisonSelection && activeView === "comparison" && ["chart", "trading"].includes(view)
      ? stockComparison?.getHighlighted() : null;
    activeView = view;
    comparisonFilter?.activate(view === "comparison");
    document.body.dataset.workspaceView = view;
    window.KlineDataStatus?.setContext({ view });
    app.hidden = !isChartView();
    document.querySelector(".data-toolbar").hidden = !isChartView() && view !== "comparison";
    document.getElementById("favorite-current").hidden = view === "comparison";
    document.getElementById("resume-chart-shortcuts").hidden = view === "comparison";
    document.getElementById("stock-comparison").hidden = view !== "comparison";
    document.getElementById("comparison-help").hidden = view !== "comparison";
    document.getElementById("data-status").hidden = view === "comparison";
    document.getElementById("comparison-sort").hidden = view !== "comparison";
    document.querySelector(".list-caption > span:last-child").textContent = view === "comparison" ? stockComparison?.getSortLabel() || "窗口涨幅 ↓" : "年内涨跌";
    stockComparison?.activate(view === "comparison");
    const selection = comparisonKey && comparisonKey !== activeKey && instrumentForKey(comparisonKey)
      ? selectStock(comparisonKey, false, false) : null;
    tradingSystem?.activate(view === "trading", { runAll });
    document.getElementById("tool-tab-primary").textContent = view === "trading" ? "策略" : view === "chart" ? "图表" : view === "comparison" ? "对比" : "工具";
    document.getElementById("tool-tab-references").disabled = !isChartView() && view !== "comparison";
    document.getElementById("tool-tab-information").disabled = !isChartView() && view !== "comparison";
    selectToolTab("primary");
    document.getElementById("chart-indicators").hidden = view !== "chart";
    document.getElementById("statistics-workspace").hidden = view !== "statistics";
    document.getElementById("market-statistics").hidden = view !== "statistics" || statisticsTab !== "slots";
    document.getElementById("indicator-statistics").hidden = view !== "statistics" || statisticsTab !== "indicators";
    indicatorStatistics?.activate(view === "statistics" && statisticsTab === "indicators");
    for (const button of document.querySelectorAll("[data-statistics-tab]")) { button.setAttribute("aria-selected", String(button.dataset.statisticsTab === statisticsTab)); button.tabIndex = button.dataset.statisticsTab === statisticsTab ? 0 : -1; }
    document.getElementById("stats-shortcuts").hidden = view !== "statistics";
    for (const button of document.querySelectorAll("[data-view]")) button.setAttribute("aria-pressed", String(button.dataset.view === view));
    if (view === "comparison") {
      setPageTitle("股票对比 · K线研究台");
    } else if (view === "statistics") {
      setPageTitle((statisticsTab === "indicators" ? "多周期指标统计" : "全市场时段统计") + " · K线研究台");
      if (statisticsTab === "slots") marketStatistics?.activate();
    } else {
      const stock = instrumentForKey(activeKey);
      setPageTitle((stock ? stock.name + " · " : "") + (view === "trading" ? "交易系统 · " : "") + chartPeriodLabel() + "K线分析");
      app.querySelector(".stock-view")?.syncVisibility?.();
    }
    syncChipCosts();
    mountLayoutControls();
    closeMobileSidebar();
    renderNavigation();
    stockEventMarkers?.contextChanged();
    queuePreferenceSave();
    return selection;
  }

  async function selectStock(key, refresh = false, reveal = true, preserveMarkerSources = false, { keepNavigationOpen = false } = {}) {
    const stock = instrumentForKey(key);
    if (!stock) return;
    if (isIndexKey(key) && key !== activeKey && !stock.hasMinuteData && /^\d+$/.test(timeframe)) setTimeframe("day");
    if (mobileSidebar === "left" && !keepNavigationOpen) closeMobileSidebar();
    layoutControlsHome.append(layoutControls);
    layoutControlsHome.hidden = false;
    if (reveal && !isChartView()) showView("chart", { followComparisonSelection: false });
    const retainedView = app.querySelector(".stock-view"), retainedSelection = displayedSelection;
    const retainedWindowDays = retainedSelection?.period === timeframe ? sharedWindowDays : requestedWindows.get(retainedSelection?.period);
    const retainedCacheKey = retainedSelection ? stockCacheKey(retainedSelection.key, retainedSelection.mode, retainedSelection.period, retainedSelection) : null;
    const retainedSummary = summaries.get(retainedCacheKey), retainedState = viewStates.get(retainedCacheKey);
    tradingSystem?.setLoading(true);
    const version = ++selectionVersion;
    selectionRequest?.abort();
    selectionRequest = new AbortController();
    const signal = selectionRequest.signal;
    for (const previous of views.values()) previous.pause?.();
    const mode = isIndexKey(key) ? "none" : adjustment;
    const period = timeframe, cacheKey = stockCacheKey(key, mode, period), requestedCycle = { cycleBasePeriod, cycleBasis };
    activeKey = key;
    fallbackPeriod.disabled = false; fallbackPeriod.value = selectedBasePeriod();
    window.KlineDataStatus?.setContext({ stock: key });
    renderNavigation();
    if (refresh) {
      for (const candidate of [...views.keys()]) {
        if (candidate.startsWith(key + ":")) {
          if (views.get(candidate) !== retainedView) views.get(candidate).dispose?.();
          views.delete(candidate);
          viewStates.delete(candidate);
          summaries.delete(candidate);
        }
      }
    }
    app.setAttribute("aria-busy", "true");
    stockEventMarkers?.contextChanged();
    stockComparison?.waitForContext();
    if (retainedView) for (const node of retainedView.children) if (!node.matches(".stock-heading")) node.inert = true;
    stockLoadToast.setAttribute("role", "status"); stockLoadToast.dataset.state = "loading";
    stockLoadToast.innerHTML = `<span class="spinner" aria-hidden="true"></span><div><strong>正在加载${escapeHTML(stock.name)}</strong><p>${retainedView ? "当前仍显示" + escapeHTML(retainedView.stockData.name) + "，载入后切换。" : "正在读取" + PERIODS[period] + "行情…"}</p></div>`;
    stockLoadToast.hidden = true;
    const loadingTimer = setTimeout(() => {
      if (version === selectionVersion && !signal.aborted) stockLoadToast.hidden = false;
    }, 300);
    const cancelLoadingTimer = () => clearTimeout(loadingTimer);
    signal.addEventListener("abort", cancelLoadingTimer, { once: true });
    try {
      if (!views.has(cacheKey)) {
        if (!retainedView) app.innerHTML = '<section class="state-panel" role="status"><h2>正在准备行情画面</h2><p>载入完成后显示K线。</p></section>';
        mountLayoutControls();
        const payload = await requestData(`${instrumentPath(key)}?year=${YEAR}&adjust=${mode}&period=${period}${cycleQuery(period)}${period === "day" ? "&historyDays=" + MAX_DAILY_HISTORY : ""}${refresh ? "&refresh=1" : ""}`, { signal });
        if (version !== selectionVersion) return;
        const data = normalizeData({ [key]: payload })[0];
        const first = data.bars.find(bar => bar.date.startsWith(YEAR + "-")), last = data.bars.at(-1);
        if (last) summaries.set(cacheKey, { close: last.c, change: first ? (last.c - first.o) / first.o * 100 : null });
        views.set(cacheKey, buildStock(data, cacheKey, refresh));
      }
      if (version !== selectionVersion) return;
      const view = views.get(cacheKey);
      views.delete(cacheKey);
      views.set(cacheKey, view);
      // Keep the catalogue light even after browsing thousands of stocks.
      while (views.size > 8) {
        const oldest = views.keys().next().value;
        views.get(oldest).dispose?.();
        views.delete(oldest);
      }
      app.replaceChildren(view);
      displayedSelection = { key, mode, period, adjustment, cycleBasePeriod, cycleBasis };
      chartMarkers.setDateRange(view.getDateWindow?.());
      chartMarkers.setStockContext(stock, groups.industry.filter(group => group.members.has(key)), preserveMarkerSources);
      chartStatisticsMarkers?.contextChanged(refresh);
      if (isChartView()) setPageTitle(stock.name + " · " + (activeView === "trading" ? "交易系统 · " : "") + chartPeriodLabel() + "K线分析");
      tradingSystem?.setContext({ stock: view.stockData, period, adjustment: mode }, { runAll: activeView === "trading" && Boolean(retainedSelection && retainedSelection.key !== key) });
      indicatorStatistics?.settingsChanged();
      syncChipCosts(refresh, true);
      if (retainedView && retainedView !== view && ![...views.values()].includes(retainedView)) retainedView.dispose?.();
      stockLoadToast.hidden = true;
      mountLayoutControls();
      view.syncVisibility?.();
      renderNavigation();
      loadStatus.textContent = stocks.length + " 只 · 通达信 / Tushare";
      return true;
    } catch (error) {
      if (version !== selectionVersion || error.cancelled) return;
      const retrySelection = () => {
        if (timeframe !== period) {
          setTimeframe(period);
        }
        if (period === "cycle") {
          cycleBasePeriod = requestedCycle.cycleBasePeriod; cycleBasis = requestedCycle.cycleBasis;
          timeSelections.delete("cycle"); selected = selectionForPeriod("cycle"); syncCycleControls();
        }
        if (!isIndexKey(key)) adjustment = mode;
        adjustmentSelect.value = adjustment;
        renderChartSettings(false);
        return selectStock(key, true, reveal, preserveMarkerSources, { keepNavigationOpen });
      };
      if (retainedView && retainedSelection) {
        if (retainedSelection.period === "cycle") { cycleBasePeriod = retainedSelection.cycleBasePeriod; cycleBasis = retainedSelection.cycleBasis; }
        activeKey = retainedSelection.key; adjustment = retainedSelection.adjustment ?? retainedSelection.mode; timeframe = retainedSelection.period;
        sharedWindowDays = retainedWindowDays || requestedWindows.get(timeframe) || DEFAULT_WINDOW_DAYS; adjustmentSelect.value = adjustment; fallbackPeriod.value = timeframe; syncCycleControls();
        views.set(retainedCacheKey, retainedView); if (retainedSummary) summaries.set(retainedCacheKey, retainedSummary); if (retainedState) viewStates.set(retainedCacheKey, retainedState);
        window.KlineDataStatus?.setContext({ stock: activeKey });
        setPageTitle(retainedView.stockData.name + " · " + (activeView === "trading" ? "交易系统 · " : "") + chartPeriodLabel() + "K线分析");
        renderChartSettings(false); renderNavigation(); retainedView.syncVisibility?.();
        stockLoadToast.setAttribute("role", "alert"); stockLoadToast.dataset.state = "error";
        stockLoadToast.hidden = false;
        stockLoadToast.innerHTML = `<div><strong>${escapeHTML(stock.name)}加载失败</strong><p>${escapeHTML(error.message)}</p><p>已保留${escapeHTML(retainedView.stockData.name)}的画面。</p><div class="stock-load-actions"><button class="btn retry-stock" type="button">重试</button><button class="btn" type="button" data-dismiss-stock-load>关闭</button></div></div>`;
        stockLoadToast.querySelector(".retry-stock").addEventListener("click", retrySelection);
        stockLoadToast.querySelector("[data-dismiss-stock-load]").addEventListener("click", () => { stockLoadToast.hidden = true; });
      } else {
        stockLoadToast.hidden = true;
        app.innerHTML = `<section class="state-panel" role="alert"><h2>${escapeHTML(stock.name)}加载失败</h2><p>${escapeHTML(error.message)}</p><button class="btn retry-stock" type="button">重试这只股票</button></section>`;
        app.querySelector(".retry-stock").addEventListener("click", retrySelection);
      }
      mountLayoutControls();
      loadStatus.textContent = "当前股票加载失败 · 可选择其他股票";
      return false;
    } finally {
      cancelLoadingTimer(); signal.removeEventListener("abort", cancelLoadingTimer);
      if (version === selectionVersion) { if (retainedView) for (const node of retainedView.children) node.inert = false; app.setAttribute("aria-busy", "false"); tradingSystem?.setLoading(false); mountLayoutControls(); stockComparison?.contextChanged(); stockEventMarkers?.contextChanged(refresh); if (activeView === "comparison") setPageTitle("股票对比 · K线研究台"); }
    }
  }

  function buildStock(stock, cacheKey, refresh = false) {
    const card = document.createElement("article");
    card.className = "stock-view";
    card.stockData = stock;
    const period = stock.meta?.period || "30", TIMES = timesForPeriod(period), selected = selectionForPeriod(period);
    const periodLabel = chartPeriodLabel(period, stock.meta?.basePeriod), rangeUnit = period === "cycle" ? "段" : period === "week" ? "周" : period === "month" ? "月" : "天";
    const defaultWindowDays = ["day", "week", "month"].includes(period) ? 480 : DEFAULT_WINDOW_DAYS;
    const longPeriod = ["week", "month", "cycle"].includes(period);
    const bars = stock.bars;
    const volumeUnit = stock.meta?.volumeUnit || "股";
    if (!bars.length) {
      card.innerHTML = `<section class="state-panel"><h2>${escapeHTML(stock.name)}暂无${period === "day" ? "日线" : YEAR + "年K线"}数据</h2><p>${escapeHTML(stock.meta?.notice || "请更新行情数据，或从左侧选择其他股票。")}</p></section>`;
      const information = document.createElement("div"); information.className = "chart-information-content";
      information.innerHTML = `<h3>${escapeHTML(stock.name)} · ${periodLabel}</h3><p class="section-note" data-stock-industry></p><p class="section-note chart-information-empty">当前股票暂无${periodLabel}行情，无法显示K线与统计详情。</p><p class="section-note">${escapeHTML(stock.meta?.notice || "请更新行情数据，或从左侧选择其他股票。")}</p>`;
      card.syncIndustry = () => { information.querySelector("[data-stock-industry]").textContent = industryStatus(stock.key); };
      card.syncVisibility = () => { card.syncIndustry(); if (activeView !== "comparison") document.getElementById("chart-information").replaceChildren(information); };
      card.dispose = () => information.remove();
      return card;
    }
    const first = bars[0], last = bars[bars.length - 1];
    const barKey = bar => period === "cycle" ? bar.date + " " + bar.time : bar.date;
    const dates = [...new Set(bars.map(barKey))];
    const rangePresets = [...(["day", "week", "month"].includes(period) ? [1, 5, 20, 60, 90, 120, 240, 480] : [1, 5, 20, 60, 90, 120]), 960, 1920, 3840];
    const dateBounds = new Map();
    bars.forEach((bar, index) => {
      const bound = dateBounds.get(barKey(bar));
      if (bound) bound.end = index + 1; else dateBounds.set(barKey(bar), { start: index, end: index + 1 });
    });
    const chartNodes = new Map();
    let indicatorKey = null, indicatorData = null, displaySubs = [], eventKey = null, eventData = null;
    const subCache = new Map();
    let tradingResult = null;
    let tradingDisplay = { points: true, returns: true };
    let lastWindowKey = null, windowSlotStats = new Map();
    const saved = viewStates.get(cacheKey);
    let windowDays = Math.min(sharedWindowDays, dates.length);
    let maxStart = dates.length - windowDays;
    const anchorIndex = saved?.anchorStart ? dates.findIndex(date => date >= saved.anchorStart) : -1;
    let windowStart = Math.max(0, Math.min(saved?.anchorStart ? anchorIndex < 0 ? maxStart : anchorIndex : saved?.windowStart ?? maxStart, maxStart));
    let windowBars = [];
    let windowDates = [];
    let windowStats;
    let suppressClick = false;
    let drag = null;
    let renderFrame = null;
    const slots = new Map(TIMES.map(time => [time, bars.filter(b => b.time === time)]));
    const priceGaps = findPriceGaps(bars, TIMES);
    let recentGaps = [];
    let activeGapId = null;
    function markerForDate(date) {
      return referenceMarkerForDate(date, period, stock.periodStarts, stock.cycles);
    }
    const candleMetricFields = [["open", "开盘涨跌幅", "o"], ["close", "收盘涨跌幅", "c"],
      ["amplitude", "振幅", null], ["high", "最高幅", "h"], ["low", "最低幅", "l"]];

    card.innerHTML = `
      <header class="stock-heading">
        <div class="stock-title-row">
        <div class="stock-identity"><div class="stock-name"><h2 title="${escapeHTML(stock.name)}">${escapeHTML(stock.name)}</h2><span class="stock-code">${escapeHTML(stock.code)}</span></div><div class="latest ${last.previousClose ? direction(last.c - last.previousClose) : "flat"}" title="截至 ${last.date} ${last.time}"><strong>${last.c.toFixed(2)}</strong><span>元</span>${last.previousClose ? `<b class="latest-change">${signed((last.c / last.previousClose - 1) * 100)}%</b>` : ""}</div></div>
        <div class="candle-metrics" role="group" aria-label="当前K线幅度">${candleMetricFields.map(([key, label]) => `<span class="candle-metric"><span>${label}</span><b class="flat" data-candle-metric="${key}">—</b></span>`).join("")}</div>
        </div>
        <div class="view-switch-mount"></div>
        <div class="stock-heading-actions"><div class="layout-controls-mount"></div><div class="header-utilities-mount"></div></div>
      </header>
      <div class="range-toolbar" role="group" aria-label="日期窗口与缩放操作"><div class="chart-period-options" role="group" aria-label="价格走势周期">${Object.entries(BASE_PERIODS).map(([key, label]) => `<button class="btn chart-period-button" type="button" data-period="${key}" aria-pressed="${key === selectedBasePeriod()}" tabindex="${key === selectedBasePeriod() ? 0 : -1}">${label}</button>`).join("")}</div><div class="range-presets">${rangePresets.filter(days => days < dates.length || days >= 960 && days !== dates.length).map(days => `<button class="btn range-preset" type="button" data-days="${days}" aria-pressed="false" title="显示${days}${rangeUnit}${days > dates.length ? "（本地仅有" + dates.length + rangeUnit + "，显示全部）" : ""}">${days}</button>`).join("")}<button class="btn range-preset" type="button" data-days="${dates.length}" aria-pressed="false" title="全部已载入行情">${["day", "week", "month", "cycle"].includes(period) ? dates.length : "全年"}</button></div><strong class="window-range" aria-live="polite"></strong></div>
      <section class="panel chart-panel" aria-label="K线图表">
        <div class="section-heading chart-heading"><h3>价格走势</h3><div class="chart-main-shortcuts indicator-strip" role="group" aria-label="主图指标（可叠加）">${Object.entries(mainLabels).map(([key, label]) => `<button class="btn" type="button" data-chart-overlay="${key}" aria-pressed="false" title="${escapeHTML(indicators.overlayNames[key] || "纯K线（无叠加）")}">${label}</button>`).join("")}</div><div class="chart-view-actions"><button class="btn chart-background-toggle" type="button" data-chart-backgrounds aria-pressed="${chartSettings.showBackgroundBlocks}" title="显示或隐藏全部背景色块及相关数字、缺口边框和编号">背景色块：${chartSettings.showBackgroundBlocks ? "开" : "关"}</button><button class="btn" type="button" data-chart-parameters>参数</button><div class="chart-reference-controls" role="group" aria-label="竖线显示"><button class="btn" type="button" data-chart-references="indices" aria-pressed="false">指数竖线</button><button class="btn" type="button" data-chart-references="industries" aria-pressed="false">行业竖线</button></div><button class="btn trading-chart-expand" type="button" aria-expanded="false">展开K线</button><details class="chart-key"><summary>图例</summary><div class="chart-legend"><span class="candle-style-legend"></span><span><i class="up-dot"></i>高于昨收</span><span><i class="down-dot"></i>低于昨收</span><span title="按相对昨收的幅度连续加深，20%及以上为最深色"><i class="color-depth-dot"></i>幅度越大越深</span><span><i class="flat-dot"></i>等于昨收 / 缺昨收</span><span><i class="previous-close-dot"></i>每日昨收</span><span><i class="gap-dot gap-up-dot"></i>向上跳空</span><span><i class="gap-dot gap-down-dot"></i>向下跳空</span><span title="涨跌幅条件达标时按当日涨跌幅着色，幅度越大越深；多来源优先涨跌幅达标来源"><i class="reference-marker-dot"></i>指数涨跌触发 · 红涨绿跌</span><span title="仅振幅达标时按来源指数当天涨跌分色：橙涨、蓝跌、紫色平盘；振幅越大越深，多来源取最大振幅"><i class="reference-amplitude-dot"></i>仅振幅触发 · 橙涨蓝跌</span><span><i class="reference-amplitude-flat-dot"></i>振幅触发 · 平盘</span></div></details></div></div>
        <div class="indicator-legend" aria-label="叠加指标图例" hidden></div>
        <div class="record-legend" aria-label="新高新低与量能背景图例" hidden></div><p class="period-notice section-note" ${stock.meta?.periodNotice || stock.meta?.historyNotice || (period === "day" && dates.length < 480) ? "" : "hidden"}>${escapeHTML(stock.meta?.periodNotice || stock.meta?.historyNotice || (period === "day" && dates.length < 480 ? "本地历史不足480日，显示已有" + dates.length + "个交易日。" : ""))}</p>
        <div class="chart-statistics-summary" data-chart-statistics-summary aria-label="当前K线统计信息" hidden></div>
        <div class="sub-pane-switches" role="group" aria-label="副图显隐（Alt+1～9）"></div><div class="chart-wrap"><div class="chart-scroll" tabindex="0" role="group" aria-label="左右方向键移动K线游标，Ctrl或Command加左右键快移10根，再加Shift快移50根；Ctrl或Command加Home和End定位首末K线；方括号切换同一时段的前后交易日；Shift加左右键平移日期窗口" aria-keyshortcuts="ArrowLeft ArrowRight Control+ArrowLeft Control+ArrowRight Meta+ArrowLeft Meta+ArrowRight Control+Shift+ArrowLeft Control+Shift+ArrowRight Meta+Shift+ArrowLeft Meta+Shift+ArrowRight Control+Home Control+End Meta+Home Meta+End [ ] Shift+ArrowLeft Shift+ArrowRight Escape"><svg class="chart-svg" viewBox="0 0 1200 600" role="img" aria-label="${escapeHTML(stock.name)}${periodLabel}K线与成交量"></svg></div><div class="sub-chart-toolbar indicator-strip" role="group" aria-label="副图指标">${Object.entries(subLabels).map(([key, label]) => `<button class="btn" type="button" data-chart-sub="${key}" aria-pressed="false" title="${escapeHTML(indicators.subNames[key])}">${label}</button>`).join("")}</div><div class="tooltip"></div></div>
        <div class="sub-indicator-legend indicator-legend" aria-label="副图指标图例">
          <div class="sub-legend-heading"><b class="sub-legend-title"></b><span class="sub-legend-date"></span><div class="sub-legend-actions">
            <button type="button" class="btn sub-parameter-edit" title="设置当前指标参数（E）">参数</button>
            <button type="button" class="btn sub-reference-toggle" aria-pressed="true">参考线</button>
            <button type="button" class="btn sub-state-toggle" aria-pressed="true">状态提示</button></div></div>
          <div class="sub-legend-values"></div><p class="sub-legend-states"></p>
        </div>
        <p class="gap-location" role="status" hidden></p>
        <p class="chart-help">←/→游标 · ↑/↓缩放 · PgUp/PgDn切股 · 1–8切换周期 · ?帮助</p>
        <div class="timeline"><span>${first.date}</span><input class="date-slider" type="range" min="0" max="${maxStart}" step="1" value="${windowStart}" aria-label="日期窗口" ${maxStart ? "" : "disabled"}><span>${last.date}</span></div>
        <div class="chart-navigation"><div class="window-actions"><button class="btn first-window" type="button">最早</button><button class="btn previous-window" type="button" title="前移10${rangeUnit}">← 前移</button><button class="btn next-window" type="button" title="后移10${rangeUnit}">后移 →</button><button class="btn latest-window" type="button">最新</button></div><div class="zoom-actions"><span class="zoom-size"></span><button class="btn zoom-out" type="button" aria-label="缩小图表" title="增加显示天数">－</button><button class="btn zoom-in" type="button" aria-label="放大图表" title="减少显示天数">＋</button><button class="btn reset-zoom" type="button" title="恢复最近${defaultWindowDays}${rangeUnit}">重置</button><button class="btn chart-fullscreen" type="button">全屏</button></div></div>
        <details class="slot-filter ${TIMES.length > 8 ? "extended-slots" : ""}"><summary>时段筛选 · ${TIMES.length}个时段（可多选）</summary><div class="controls"><div class="control-heading"><span>显示时段 <span class="visible-count" aria-live="polite"></span></span><div class="control-actions"><button class="btn show-all" type="button">全部显示</button><button class="btn hide-all" type="button">全部隐藏</button></div></div><div class="slot-panel" aria-label="时段筛选"></div></div></details>
      </section>
      <details class="analysis-section" aria-label="窗口分析"><summary>窗口分析 <span>窗口统计 · 每日分布 · 价格缺口 · 时段统计</span></summary>
      <section class="metrics-grid window-metrics" aria-label="当前日期窗口统计"></section>
      <div class="analysis-tabs" role="tablist" aria-label="窗口分析类型" aria-keyshortcuts="P Shift+P" title="切换窗口分析（P / Shift+P）">${[["daily", "每日涨跌"], ["gaps", "价格缺口"], ["slots", "时段统计"]].map(([key, label]) => `<button class="btn analysis-tab" type="button" id="analysis-tab-${stock.key}-${key}" data-analysis="${key}" role="tab" aria-selected="${key === "daily"}" aria-controls="analysis-panel-${stock.key}-${key}" tabindex="${key === "daily" ? 0 : -1}">${label}</button>`).join("")}</div>
      <section class="panel daily-return-panel analysis-panel" id="analysis-panel-${stock.key}-daily" role="tabpanel" aria-labelledby="analysis-tab-${stock.key}-daily" tabindex="0" data-analysis="daily"></section>
      <section class="panel gap-panel analysis-panel" id="analysis-panel-${stock.key}-gaps" role="tabpanel" aria-labelledby="analysis-tab-${stock.key}-gaps" tabindex="0" data-analysis="gaps" hidden>
        <div class="section-heading"><h3>最近5个价格缺口 <span class="badge gap-count"></span></h3><span class="section-note gap-as-of"></span></div>
        <p class="gap-empty" hidden>当前窗口未发现价格缺口。</p>
        <div class="table-scroll gap-table-wrap"><table aria-label="最近价格缺口"><thead><tr><th scope="col">发生时间</th><th scope="col">方向</th><th scope="col">缺口区间 / 元</th><th scope="col">幅度 / 元（%）</th><th scope="col">回补状态</th><th scope="col">操作</th></tr></thead><tbody class="gap-rows"></tbody></table></div>
        <details class="stat-method"><summary>缺口识别口径</summary><p>按原始相邻${periodLabel}K线识别：本根最低价高于前根最高价为向上缺口；本根最高价低于前根最低价为向下缺口。边界相等不计入；已知缺失时段之间不作比较。当前窗口内按发生时间倒序显示最近5个，隐藏时段不影响识别。</p><p>幅度以相邻前根的缺口边界价格为基准。后续最低价触及向上缺口下沿，或最高价触及向下缺口上沿，记为已回补；只进入部分价格区间记为部分回补。状态截至当前窗口末根K线，图中阴影从缺口出现延伸至首次完全回补或窗口末尾。行情为不复权时，除权除息也可能产生价格缺口。</p></details>
      </section>
      <section class="panel analysis-panel" id="analysis-panel-${stock.key}-slots" role="tabpanel" aria-labelledby="analysis-tab-${stock.key}-slots" tabindex="0" data-analysis="slots" hidden>
        <div class="section-heading"><h3>时段统计</h3><span class="section-note">当前日期窗口内统计 · 汇总随已选时段更新</span></div>
        <div class="selection-stats" aria-live="polite"></div>
        <div class="table-scroll"><table aria-label="各${periodLabel}时段统计"><thead><tr><th scope="col">时段</th><th scope="col">样本数</th><th scope="col">涨 / 跌 / 平</th><th scope="col">上涨占比</th><th scope="col">平均涨跌幅</th><th scope="col">平均振幅</th><th scope="col">平均成交量 / ${escapeHTML(volumeUnit)}</th></tr></thead><tbody class="slot-stats-body"></tbody></table></div>
        <details class="stat-method"><summary>统计口径</summary><p>${period === "day" ? "日线最多载入最近" + (stock.meta?.historyDays || 480) + "个已收盘交易日，可跨年；默认展示最近480个，历史不足时显示已有数据。" : longPeriod ? "周、月线汇总本地全部已收盘日线，默认展示最近480" + rangeUnit + "；不足时显示已有数据。" : "数据范围为北京时间今年1月1日至今；默认窗口为最近60个交易日，不足60日时显示已有数据，可放大至1个交易日或缩小至年内全部数据。"}左侧涨跌幅使用年内全部数据，最新收盘固定为最新行情；窗口指标、缺口和时段明细使用当前日期窗口，随平移及缩放更新。隐藏时段不改变窗口指标。</p><p>窗口涨跌幅 =（末根收盘 − 首根开盘）/ 首根开盘；窗口振幅 =（最高价 − 最低价）/ 首根开盘。最大回撤为窗口内收盘价相对此前最高收盘价的最大跌幅，以正值表示。</p><p>时段汇总仅统计当前窗口内已显示K线。上涨 / 下跌 / 平盘分别按收盘价大于 / 小于 / 等于本根开盘价判断；上涨占比 = 上涨根数 / 样本数（含平盘）。平均涨跌幅、平均振幅分别为每根（收 − 开）/ 开、（高 − 低）/ 开的算术平均，不代表策略累计收益。时段标签为K线结束时间。</p></details>
      </section>
      </details>`;

    const analysisTabs = [...card.querySelectorAll(".analysis-tab")];
    function activateAnalysis(key) {
      for (const button of analysisTabs) {
        const active = button.dataset.analysis === key;
        button.setAttribute("aria-selected", String(active)); button.tabIndex = active ? 0 : -1;
      }
      for (const panel of card.querySelectorAll(".analysis-panel")) panel.hidden = panel.dataset.analysis !== key;
    }
    for (const button of analysisTabs) button.addEventListener("click", event => {
      card.querySelector(".analysis-section").open = true;
      activateAnalysis(button.dataset.analysis);
      if (event.detail > 0) focusChart(button);
    });
    activateAnalysis(saved?.analysis || "daily");
    card.querySelector(".analysis-tabs").addEventListener("keydown", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      const current = analysisTabs.indexOf(event.target);
      const index = event.key === "Home" ? 0 : event.key === "End" ? analysisTabs.length - 1
        : event.key === "ArrowLeft" ? (current + analysisTabs.length - 1) % analysisTabs.length : event.key === "ArrowRight" ? (current + 1) % analysisTabs.length : null;
      if (index === null || current < 0) return;
      event.preventDefault(); analysisTabs[index].click(); analysisTabs[index].focus({ preventScroll: true });
    });

    const dailyReturns = window.createDailyReturns({ root: card.querySelector(".daily-return-panel"), request: requestData,
      endpoint: instrumentPath(stock.key) + "/daily-returns",
      key: stock.key, year: YEAR, adjustment: cacheKey.split(":")[1], historyDays: period === "day" ? stock.meta?.historyDays || 480 : null,
      allHistory: ["week", "month"].includes(period), refresh, esc: escapeHTML });
    const periodOptions = card.querySelector(".chart-period-options");
    function activatePeriod(next, keepButtonFocus = true) {
      const origin = document.activeElement;
      Promise.resolve(changeTimeframe(next)).then(() => {
        if (selectedBasePeriod() !== next || !isChartView() || mobileSidebar || document.querySelector("dialog[open]")) return;
        if (document.activeElement !== origin && document.activeElement !== document.body) return;
        if (keepButtonFocus) app.querySelector(`.chart-period-button[data-period="${next}"]`)?.focus({ preventScroll: true });
        else focusChart(origin);
      });
    }
    periodOptions.addEventListener("click", event => {
      const button = event.target.closest(".chart-period-button");
      if (button) activatePeriod(button.dataset.period, event.detail === 0);
    });
    periodOptions.addEventListener("keydown", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      const buttons = [...periodOptions.querySelectorAll("button")], current = buttons.indexOf(event.target);
      if (current < 0) return;
      const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : event.key === "ArrowLeft" ? (current + buttons.length - 1) % buttons.length : event.key === "ArrowRight" ? (current + 1) % buttons.length : null;
      if (index === null) return;
      event.preventDefault(); activatePeriod(buttons[index].dataset.period);
    });
    const svg = card.querySelector(".chart-svg");
    const tip = card.querySelector(".tooltip");
    const plot = card.querySelector(".chart-scroll");
    const chartPanel = card.querySelector(".chart-panel");
    const statisticsSummary = card.querySelector("[data-chart-statistics-summary]");
    const candleMetrics = card.querySelector(".candle-metrics");
    const candleMetricNodes = new Map(candleMetricFields.map(([key]) => [key, candleMetrics.querySelector(`[data-candle-metric="${key}"]`)]));
    const information = document.createElement("div"); information.className = "chart-information-content";
    information.innerHTML = `<h3>${escapeHTML(stock.name)} · ${periodLabel}</h3><p class="section-note" data-stock-industry></p><p class="section-note chart-statistics-status" data-chart-statistics-status role="status" aria-live="polite" hidden></p>`;
    const statisticsNote = information.querySelector("[data-chart-statistics-status]");
    const informationHint = document.createElement("p"); informationHint.className = "section-note chart-information-empty";
    informationHint.textContent = "将鼠标移到K线上查看详情；点击K线或使用方向键可固定信息，按Esc取消。";
    tip.setAttribute("aria-label", "当前K线详情");
    const subInformation = document.createElement("div"); subInformation.className = "sub-information-groups";
    information.append(statisticsSummary, informationHint, tip, subInformation);
    const wholeStatistics = new Map();
    let industryPaused = true;
    const industryBreadth = window.KlineIndustryBreadth.create({ request: requestData, onChange: () => {
      if (app.querySelector(".stock-view") === card) scheduleRender();
    } });
    function syncIndustry(refreshIndustry = false) {
      information.querySelector("[data-stock-industry]").textContent = industryStatus(stock.key);
      const visible = chartSettings.subPanes.some(pane => pane.visible && pane.subIndicator.startsWith("industry"));
      const group = groupsState === "ready" && !groupWarnings.industry?.length ? industryForStock(stock.key) : null;
      const active = !industryPaused && app.querySelector(".stock-view") === card;
      const context = visible && group && active ? { stock: stock.key, period, cycleContext: stock.cycleContext, adjust: stock.meta.adjustmentKey || cacheKey.split(":")[1],
        start: bars[0].date + " " + bars[0].time, end: bars.at(-1).date + " " + bars.at(-1).time,
        industry: group.id, industryName: group.name, members: group.codes } : null;
      industryBreadth.sync(context, visible ? industryStatus(stock.key) : "", refreshIndustry);
    }
    card.syncIndustry = () => syncIndustry();
    function mountInformation() {
      information.querySelector("[data-stock-industry]").textContent = industryStatus(stock.key);
      if (activeView === "comparison") return;
      if (document.fullscreenElement === chartPanel) chartPanel.append(information);
      else document.getElementById("chart-information").replaceChildren(information);
    }
    function syncReferenceControls() {
      const { visibility, boardIds } = chartMarkers.getSettings();
      const legend = card.querySelector(".chart-legend");
      let sourceKey = legend.querySelector(".reference-source-key");
      if (!sourceKey) {
        sourceKey = document.createElement("span"); sourceKey.className = "reference-source-key";
        sourceKey.innerHTML = '<span data-reference-kind-key="industry"><i></i>行业（叠加覆盖）</span><span data-reference-kind-key="index"><i></i>指数</span>';
        legend.prepend(sourceKey);
        legend.querySelector(".reference-marker-dot").parentElement.lastChild.textContent = "涨跌触发 · 红涨绿跌";
      }
      let indexSymbols = legend.querySelector(".reference-index-symbols");
      if (!indexSymbols) {
        indexSymbols = document.createElement("span"); indexSymbols.className = "reference-index-symbols";
        sourceKey.after(indexSymbols);
      }
      const indexLines = visibility.indices && indicators.markerStyleFor(chartSettings, "index") === "line";
      const industryLines = visibility.industries && indicators.markerStyleFor(chartSettings, "industry") === "line";
      indexSymbols.innerHTML = (indexLines ? indicators.commonReferenceIndices.flatMap(index => {
        const boardId = index.ids.find(id => boardIds.includes(id));
        return boardId ? [`<span data-reference-index-symbol="${boardId}" title="${index.label}竖线根部标记；颜色表示涨跌幅或振幅触发"><b>${index.mark}</b>${index.label}</span>`] : [];
      }).join("") + '<span title="其他指数竖线底部显示代表来源的六位指数代码">其他指数：代码</span>' : "");
      indexSymbols.hidden = !indexSymbols.childElementCount;
      let industrySymbol = legend.querySelector(".reference-industry-symbol");
      if (!industrySymbol) {
        industrySymbol = document.createElement("span"); industrySymbol.className = "reference-industry-symbol";
        industrySymbol.innerHTML = '<b class="marker-index-symbol">行</b>行业';
        industrySymbol.title = "行业竖线底部标识，与指数分行显示；颜色表示涨跌幅或振幅触发";
        indexSymbols.after(industrySymbol);
      }
      industrySymbol.hidden = !industryLines;
      sourceKey.title = "行业与指数可分别选择三角、竖线、圆点、菱形、方块、箭头或短柱：指数空心，行业实心；行业竖线和两类短柱按涨跌幅对数映射，上涨贴底、下跌贴顶，10%封顶主图50%。行业竖线及短柱50%半透明，位于K线下层；重叠时行业叠加在指数上，指数完整保留";
      for (const key of sourceKey.querySelectorAll("[data-reference-kind-key]")) {
        const shape = indicators.referenceEventShape(indicators.markerStyleFor(chartSettings, key.dataset.referenceKindKey), { x: 7, y: 6, top: 1, bottom: 11, size: 4, change: 10, color: "currentColor", sourceType: key.dataset.referenceKindKey, dash: true });
        key.querySelector("i").innerHTML = `<svg viewBox="0 0 14 12" aria-hidden="true"><${shape.tag} ${Object.entries(shape.attrs).map(([name, value]) => `${name}="${escapeHTML(value)}"`).join(" ")}/></svg>`;
      }
      if (!legend.querySelector(".statistics-marker-key") && chartStatisticsMarkers) {
        const statisticsKey = document.createElement("span"); statisticsKey.className = "statistics-marker-key";
        statisticsKey.title = "新高新低、多头空头、每日涨跌幅与振幅四组分别显示和设置样式；从左到右固定排列。涨跌幅红涨绿跌，振幅紫色；占比越大颜色越深，对数高度最高为主图50%，差值为零保留顶部2px灰线。";
        const entries = chartStatisticsMarkers.getLegend();
        statisticsKey.innerHTML = chartStatisticsMarkers.getGroups().map(config => `<span>${config.label}：</span>` + entries.filter(entry => entry.group === config.group).map(entry =>
          `<span data-statistics-kind-key="${entry.state}"><i style="background:linear-gradient(90deg,${entry.light},${entry.dark})"></i>${entry.label}${entry.state === "amplitude" ? "" : "更多"}</span>`).join("")).join("") + '<span data-statistics-style-note></span>';
        legend.append(statisticsKey);
      }
      const statisticsStyleNote = legend.querySelector("[data-statistics-style-note]");
      if (statisticsStyleNote) {
        const groups = chartStatisticsMarkers.getSettings().groups;
        statisticsStyleNote.textContent = chartStatisticsMarkers.getGroups()
          .map(({ group, label, kind }) => {
            const style = indicators.markerStyleFor(chartSettings, kind);
            return label + "：" + (!groups[group] ? "隐藏" : indicators.markerStyleNames[style] + (["line", "bar"].includes(style) ? " · 最高50%" : ""));
          })
          .join(" · ") + " · 正差贴底 · 负差贴顶 · 差值占比越大越深 · 零差2px灰线";
      }
      card.querySelector(".chart-reference-controls").setAttribute("aria-label", "事件标记显示");
      let statisticsButton = card.querySelector("[data-chart-statistics]");
      if (!statisticsButton) {
        statisticsButton = document.createElement("button"); statisticsButton.type = "button"; statisticsButton.className = "btn";
        statisticsButton.setAttribute("data-chart-statistics", ""); statisticsButton.textContent = "统计标记";
        card.querySelector(".chart-reference-controls").append(statisticsButton);
      }
      syncStatisticsStatus();
      let eventsButton = card.querySelector("[data-chart-stock-events]");
      if (!eventsButton) {
        eventsButton = document.createElement("button"); eventsButton.type = "button"; eventsButton.className = "btn";
        eventsButton.setAttribute("data-chart-stock-events", ""); eventsButton.textContent = "个股事件";
        eventsButton.addEventListener("click", () => stockEventMarkers?.toggle());
        card.querySelector(".chart-reference-controls").append(eventsButton);
      }
      eventsButton.setAttribute("aria-pressed", String(stockEventMarkers?.getSettings().enabled ?? true));
      for (const button of card.querySelectorAll("[data-chart-references]")) {
        const enabled = visibility[button.dataset.chartReferences];
        button.setAttribute("aria-pressed", String(enabled));
        button.textContent = (button.dataset.chartReferences === "industries" ? "行业" : "指数") + "标记";
        button.title = (enabled ? "隐藏" : "显示") + (button.dataset.chartReferences === "industries" ? "行业" : "指数") + "涨跌、振幅事件标记";
        button.setAttribute("aria-label", button.title);
      }
    }
    function syncStatisticsStatus() {
      const enabled = chartStatisticsMarkers?.getSettings().enabled || false;
      const state = chartStatisticsMarkers?.getStatus();
      const button = card.querySelector("[data-chart-statistics]");
      button.setAttribute("aria-pressed", String(enabled));
      button.setAttribute("aria-busy", String(enabled && Boolean(state?.busy)));
      button.title = (enabled ? "隐藏" : "显示") + "新高新低、多头空头统计信息标记" + (enabled && state?.text ? " · " + state.text : "");
      const note = statisticsNote;
      note.hidden = !enabled;
      note.textContent = enabled && state?.text ? "统计标记：" + state.text : "";
      if (!enabled || state?.busy) {
        const summary = statisticsSummary;
        summary.hidden = true; summary.textContent = ""; delete summary.dataset.statisticsSummaryAt;
      }
    }
    function syncStatisticsSummary(bar = windowBars.findLast(row => selected.has(row.time))) {
      const summary = statisticsSummary;
      const point = bar && chartStatisticsMarkers?.snapshot(bar.date, bar.time, period);
      summary.hidden = !point;
      if (!point) { summary.textContent = ""; delete summary.dataset.statisticsSummaryAt; return; }
      const count = chartStatisticsMarkers.countText;
      const styles = chartStatisticsMarkers.markerStyles(point);
      const values = [[`${point.lookback}根新高`, point.records, "high"], [`${point.lookback}根新低`, point.records, "low"],
        ["多头", point.breadth, "bull"], ["空头", point.breadth, "bear"]];
      summary.dataset.statisticsSummaryAt = bar.date + " " + bar.time;
      summary.innerHTML = `<div class="statistics-summary-heading"><strong>统计信息 · ${escapeHTML(point.scopeLabel)}</strong><span>截至 ${escapeHTML(point.at)}</span></div>
        <div class="statistics-summary-counts">${values.map(([label, row, key]) => `<span>${escapeHTML(label)} <b data-statistics-count="${key}">${escapeHTML(count(row, key))}</b></span>`).join("")}</div>
        <div class="statistics-summary-differences">${styles.map(style => `<span style="color:${style.color}" data-statistics-difference="${style.group}">${escapeHTML(chartStatisticsMarkers.differenceText(style))}</span>`).join("")}</div>
        <p class="section-note">${escapeHTML(point.breadth.name)} · 新高新低有效 ${point.records.eligible}/${point.records.scopeTotal} · 多空有效 ${point.breadth.eligible}/${point.breadth.scopeTotal} · 悬停或点击K线选择日期</p>
        <p class="section-note statistics-trigger-summary">${escapeHTML(chartStatisticsMarkers.triggerText(point))}</p>
        <div class="statistics-threshold-summary">${chartStatisticsMarkers.thresholdLines(point).map(line => `<p class="section-note">${escapeHTML(line)}</p>`).join("")}</div>`;
    }
    function syncCandleMetrics(bar = windowBars.findLast(row => selected.has(row.time))) {
      const baseline = bar && (longPeriod ? bar.previousPeriodClose : bar.previousClose);
      const baselineDate = bar && (longPeriod ? bar.previousPeriodCloseDate : bar.previousCloseDate);
      const validBaseline = Number.isFinite(baseline) && baseline > 0;
      candleMetrics.dataset.candleAt = bar ? bar.date + " " + bar.time : "";
      candleMetrics.dataset.candleIndex = bar?.i ?? "";
      candleMetrics.dataset.candleBaseline = validBaseline ? String(baseline) : "";
      candleMetrics.title = bar ? `当前K线：${bar.date} ${bar.time} · ${periodLabel} · `
        + (validBaseline ? `基准收盘价 ${baseline.toFixed(6).replace(/\.?0+$/, "")}（${baselineDate || "日期未知"}）` : "前收盘基准缺失，无法计算幅度")
        + "；开盘/收盘/最高/最低幅 = (对应价格 / 基准收盘价 − 1) × 100%；振幅 = (最高价 − 最低价) / 基准收盘价 × 100%。"
        : "当前窗口没有可见K线。";
      for (const [key, , field] of candleMetricFields) {
        const value = validBaseline ? (field ? bar[field] / baseline - 1 : (bar.h - bar.l) / baseline) * 100 : null;
        const rounded = Number.isFinite(value) ? Number(value.toFixed(2)) : null;
        const node = candleMetricNodes.get(key);
        node.textContent = rounded === null ? "—" : (field && rounded > 0 ? "+" : "") + rounded.toFixed(2) + "%";
        node.className = field && rounded !== null ? direction(rounded) : "flat";
      }
    }
    syncReferenceControls();
    let visibleSubSelection = null, visibleOverlaySelection = [];
    bindIndicatorStrips(card);
    const fullscreenButton = card.querySelector(".chart-fullscreen");
    fullscreenButton.disabled = typeof chartPanel.requestFullscreen !== "function";
    let fullscreenChanging = false;
    async function toggleChartFullscreen() {
      if (fullscreenButton.disabled || fullscreenChanging || app.getAttribute("aria-busy") === "true") return;
      fullscreenChanging = true;
      try {
        if (document.fullscreenElement === chartPanel) await document.exitFullscreen();
        else await chartPanel.requestFullscreen();
      } catch { fullscreenButton.title = "浏览器暂未允许全屏，可收起侧栏扩大图表。"; }
      finally { fullscreenChanging = false; }
    }
    const onFullscreenChange = () => { if (app.querySelector(".stock-view") === card) { mountInformation(); scheduleRender(); } };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    card.addEventListener("click", event => {
      const title = event.target.closest("[data-edit-sub-pane]");
      if (title && app.getAttribute("aria-busy") !== "true") { selectSubPane(Number(title.dataset.editSubPane)); return; }
      const button = event.target.closest("button"); if (!button || app.getAttribute("aria-busy") === "true") return;
      if (button.dataset.chartOverlay) {
        const key = button.dataset.chartOverlay;
        applyChartSettings({ ...chartSettings, overlays: key === "none" ? [] : chartSettings.overlays.includes(key) ? chartSettings.overlays.filter(value => value !== key) : [...chartSettings.overlays, key] });
      }
      if (button.dataset.toggleSubPane) { toggleSubPane(Number(button.dataset.toggleSubPane)); return; }
      if (button.dataset.chartSub) setSubIndicator(button.dataset.chartSub);
      if (button.hasAttribute("data-chart-backgrounds")) applyChartSettings({ ...chartSettings, showBackgroundBlocks: !chartSettings.showBackgroundBlocks });
      if (button.hasAttribute("data-chart-parameters")) openParameters();
      if (button.hasAttribute("data-chart-statistics")) chartStatisticsMarkers.setEnabled(!chartStatisticsMarkers.getSettings().enabled);
      if (button.hasAttribute("data-chart-references")) {
        const group = button.dataset.chartReferences;
        chartMarkers.setVisibility({ [group]: !chartMarkers.getSettings().visibility[group] });
      }
      if (button.matches(".trading-chart-expand")) { tradingChartExpanded = !tradingChartExpanded; scheduleRender(); queuePreferenceSave(); }
      if (button.matches(".chart-fullscreen")) toggleChartFullscreen();
      if (event.detail > 0 && (button.dataset.chartOverlay || button.dataset.chartSub || button.hasAttribute("data-chart-backgrounds"))) focusChart(button);
    });
    card.addEventListener("keydown", event => {
      if (!event.target.matches("[data-edit-sub-pane]") || !["Enter", " "].includes(event.key)
        || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || app.getAttribute("aria-busy") === "true") return;
      event.preventDefault(); if (!event.repeat) selectSubPane(Number(event.target.dataset.editSubPane));
    });
    for (const group of card.querySelectorAll(".chart-main-shortcuts, .sub-chart-toolbar")) group.addEventListener("keydown", event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.target.matches("select")) return;
      const buttons = [...group.querySelectorAll("button")], current = buttons.indexOf(event.target);
      if (current < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
      buttons[index].focus({ preventScroll: true });
    });
    tip.addEventListener("click", event => {
      if (event.target.closest(".tooltip-close")) { hideChartCursor(); plot.focus({ preventScroll: true }); }
      const locate = event.target.closest("[data-tooltip-trade-index]");
      if (locate) card.focusBar(Number(locate.dataset.tooltipTradeIndex));
    });
    let dateCursor = null, cursorLine = null, cursorBackground = null, cursorLabel = null, chartGeometry = null;
    let cursorBarIndex = null, cursorKeyboard = false;
    let cursorTradeIds = [];
    const subLegendTemplate = card.querySelector(".sub-indicator-legend");
    const subLegends = document.createElement("div"); subLegends.className = "sub-indicator-legends";
    subLegendTemplate.replaceWith(subLegends);
    subLegends.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || app.getAttribute("aria-busy") === "true") return;
      const number = Number(button.closest("[data-sub-pane]").dataset.subPane);
      if (button.matches(".sub-legend-title, .sub-parameter-edit")) {
        selectSubPane(number); if (button.matches(".sub-parameter-edit")) openParameters(false, true); return;
      }
      const field = button.matches(".sub-reference-toggle") ? "references" : button.matches(".sub-state-toggle") ? "states" : null;
      if (field) {
        const pane = chartSettings.subPanes[number - 1];
        applyChartSettings(indicators.updateSubPane(chartSettings, number, { subDisplay: { ...pane.subDisplay, [field]: !pane.subDisplay[field] } }));
        if (event.detail > 0) focusChart(button);
      }
    });
    function formatSubValue(value, unit = "", unsigned = false, kind = "") {
      if (!Number.isFinite(value)) return "—";
      if (unit === "股") return (value < 0 ? "−" : "") + fmtVol(Math.abs(value)) + "股";
      if (unit === "元" && kind === "amount") return fmtAmount(value) + "元";
      if (unit === "日") return value + "日";
      return (unit === "%" && !unsigned ? signed(value) : value.toFixed(2)) + unit;
    }
    function coloredSubSummary(text, direction) {
      return `<span class="${direction}">${escapeHTML(text)}</span>`;
    }
    function directionSubStatistics(summary) {
      return [["up", "上涨", "涨幅"], ["down", "下跌", "跌幅"]].map(([key, label, metric]) => {
        const stats = summary[key];
        const readings = [["maximum", "最大"], ["minimum", "最小"], ["average", "平均"], ["median", "中位"]]
          .map(([field, name]) => `${name}${metric} ${formatSubValue(stats[field], "%")}`);
        return `<span class="change-amplitude-direction-statistics ${stats.count ? key : "flat"}" data-sub-direction-statistics="${key}">${escapeHTML(`${label}统计：次数 ${stats.count} · ` + readings.join(" · "))}</span>`;
      }).join("");
    }
    function signalReadings(bar, sub) {
      const signal = sub.signalAnnotations?.[bar.i];
      return signal ? [{ key: "priorFiveReturn", label: "前5日累计涨跌幅", value: signal.priorFiveReturn, unit: "%",
        color: signal.priorFiveReturn > 0 ? "var(--up)" : signal.priorFiveReturn < 0 ? "var(--down)" : "var(--muted)",
        missing: signal.priorFiveReason ? "（" + signal.priorFiveReason + "）" : "" },
      { key: "previousSignalGap", label: "距上次信号", value: signal.gapDays, unit: "日", color: "var(--accent)",
        missing: signal.gapReason ? "（" + signal.gapReason + "）" : "" }] : [];
    }
    function subReadings(bar, sub) {
      if (sub.id.startsWith("industry")) {
        const point = sub.industryPoints?.[bar.i], kind = sub.id === "industryChange" ? "change" : "amplitude";
        if (!point) return [{ key: "industryMissing", label: "行业样本缺失 · " + (sub.industryMessage || ""), value: null }];
        const stats = point[kind];
        return Object.entries(stats.rates).flatMap(([direction, rates]) => rates.map((value, i) => ({
          key: direction + i, label: `${direction === "up" ? "涨幅 >" : direction === "down" ? "跌幅 < −" : "振幅 >"} ${indicators.breadthThresholds[i]}% · ${stats.counts[direction][i]} / ${stats.eligible}只`,
          value, unit: "%", unsigned: true, color: direction === "up" ? "var(--up)" : direction === "down" ? "var(--down)" : "#ffd000"
        })));
      }
      if (sub.id === "changeAmplitude") return [...["change", "amplitude"].map(key => {
        const value = sub.rawValues[key][bar.i], drawn = key === "change" ? sub.histogram[bar.i] : sub.lines[0].values[bar.i];
        return { key, label: key === "change" ? "涨跌幅" : "振幅", value, unit: "%", unsigned: key === "amplitude",
          color: key === "amplitude" ? sub.lines[0].color : value > 0 ? "var(--up)" : value < 0 ? "var(--down)" : "var(--muted)",
          missing: !Number.isFinite(value) ? "（前收或行情缺失）" : !Number.isFinite(drawn) ? "（已过滤）" : "" };
      }), ...signalReadings(bar, sub)];
      const readings = sub.lines.map(line => ({ ...line, value: line.values[bar.i], unit: sub.unit }));
      if (sub.id === "volume") readings.unshift({ key: "volume", label: "成交量", value: bar.v, color: "var(--text)", unit: volumeUnit });
      if (sub.id === "amount") readings.unshift({ key: "amount", label: "成交额", value: bar.amount, color: "var(--text)", unit: "元" });
      if (sub.histogram) readings.push({ key: "macdColumn", label: "MACD柱", value: sub.histogram[bar.i], color: "var(--text)", unit: sub.unit });
      for (const series of [sub.dailyHistogram, ...sub.histograms].filter(Boolean)) {
        const value = (series.rawValues || series.values)[bar.i];
        readings.push({ ...series, value, unit: "%", missing: !Number.isFinite(value)
          ? series === sub.dailyHistogram ? "（昨收缺失）" : "（历史样本不足或行情缺失）"
          : !Number.isFinite(series.values[bar.i]) ? "（已过滤）" : "" });
      }
      for (const metric of sub.states[bar.i].metrics) readings.push({ ...metric, color: "var(--muted)" });
      readings.push(...signalReadings(bar, sub));
      return readings;
    }
    function updateSubLegend(bar = windowBars.findLast(row => selected.has(row.time))) {
      if (!indicatorData) return;
      updateSubInformation(bar);
      for (const { number, pane, sub } of displaySubs) {
        let subLegend = subLegends.querySelector(`[data-sub-pane="${number}"]`);
        if (!subLegend) {
          subLegend = subLegendTemplate.cloneNode(true); subLegend.dataset.subPane = number;
          const title = document.createElement("button"); title.type = "button"; title.className = "text-button sub-legend-title";
          subLegend.querySelector(".sub-legend-title").replaceWith(title); subLegends.append(subLegend);
        }
        subLegend.querySelector(".sub-legend-title").textContent = "副图 " + number + " · " + sub.name + (sub.warnings?.length ? " · " + sub.warnings.join("；") : "") + (sub.unit ? " / " + sub.unit : "") + (number === chartSettings.activeSubPane ? " · 正在编辑副图 " + number : "");
        subLegend.querySelector(".sub-legend-date").textContent = bar ? bar.date + " " + bar.time : "无可见K线";
        subLegend.querySelector(".sub-legend-values").innerHTML = (bar ? subReadings(bar, sub) : []).map(reading =>
          `<span style="color:${reading.color}" data-sub-reading="${reading.key}">${escapeHTML(reading.label)} <b>${escapeHTML(formatSubValue(reading.value, reading.unit, reading.unsigned, sub.id) + (reading.missing || ""))}</b></span>`).join("")
          + (sub.id === "rangeReturn" ? '<span class="indicator-tip">同柱叠加 · 涨空心 / 跌实心</span>' : "")
          + (sub.id.startsWith("industry") ? `<span class="indicator-tip">${escapeHTML(sub.industryMessage)} · 累计阈值 0 / 3 / 5 / 7 / 10%，高阈值覆盖低阈值</span>` : "");
        if (sub.windowSummary) {
          const summary = sub.windowSummary;
          const counts = [["up", "上涨"], ["down", "下跌"], ["flat", "平盘"]].map(([key, label]) =>
            coloredSubSummary(`${label} ${summary[key].count} 根（${percent(summary[key].rate)}）`, Number.isFinite(summary[key].rate) ? key : "flat"));
          subLegend.querySelector(".sub-legend-values").insertAdjacentHTML("beforeend",
            `<span class="indicator-tip change-amplitude-summary" data-sub-window-summary>窗口涨跌统计：${counts.join(" · ")}`
              + escapeHTML(` · 有效 ${summary.count} / ${summary.total} 根 · 缺失 ${summary.missing} 根 · 原始值，含平盘占比`)
              + directionSubStatistics(summary) + "</span>");
        }
        if (sub.topSummary) {
          const top = sub.topSummary;
          const count = top.up.displayed + top.down.displayed;
          const counts = [["up", "上涨"], ["down", "下跌"]].map(([key, label]) =>
            coloredSubSummary(`${label} ${top[key].displayed} 根（${percent(count ? top[key].displayed / count * 100 : null)}）`, count ? key : "flat"));
          const summaries = ["up", "down"].filter(direction => top.mode === "both" || top.mode === direction).map(direction => {
            const group = top[direction], label = direction === "up" ? "上涨" : "下跌";
            const cutoff = group.cutoff === null ? "—" : formatSubValue(direction === "up" ? group.cutoff : -group.cutoff, "%");
            return coloredSubSummary(`${label}Top ${top.percent}%：显示 ${group.displayed} / ${group.total} 根 · 边界 ${cutoff}`, group.cutoff === null ? "flat" : direction);
          });
          subLegend.querySelector(".sub-legend-values").insertAdjacentHTML("beforeend",
            `<span class="indicator-tip change-amplitude-summary" data-sub-top-statistics title="占比以当前窗口内通过Top和涨跌阈值过滤的实际涨跌柱为分母；边界并列全部计入，振幅不参与统计。">${escapeHTML(`Top ${top.percent}% 涨跌统计（叠加阈值后）：`) + counts.join(" · ") + escapeHTML(` · 合计 ${count} 根`) + directionSubStatistics(sub.topStatistics)}</span>`
            + `<span class="indicator-tip change-amplitude-top-summary" data-sub-top-summary>${summaries.join("；") + " · 并列全部保留"}</span>`
            + (count ? "" : '<span class="indicator-tip" data-sub-top-empty>当前窗口无符合Top筛选及阈值的涨跌柱，振幅仍独立过滤。</span>'));
        }
        if (sub.id === "rangeReturn") for (const series of [sub.dailyHistogram, ...sub.histograms].filter(Boolean)) {
          const top = series.topSummary;
          if (!top) continue;
          const count = top.up.displayed + top.down.displayed;
          const counts = [["up", "上涨"], ["down", "下跌"]].map(([key, label]) =>
            coloredSubSummary(`${label} ${top[key].displayed} 根（${percent(count ? top[key].displayed / count * 100 : null)}）`, count ? key : "flat"));
          const summaries = ["up", "down"].filter(direction => top.mode === "both" || top.mode === direction).map(direction => {
            const group = top[direction], label = direction === "up" ? "上涨" : "下跌";
            const cutoff = group.cutoff === null ? "—" : formatSubValue(direction === "up" ? group.cutoff : -group.cutoff, "%");
            return coloredSubSummary(`${label}Top ${top.percent}%：显示 ${group.displayed} / ${group.total} 根 · 边界 ${cutoff}`, group.cutoff === null ? "flat" : direction);
          });
          subLegend.querySelector(".sub-legend-values").insertAdjacentHTML("beforeend",
            `<span class="indicator-tip change-amplitude-summary range-return-top-group" data-range-return-top-series="${escapeHTML(series.key)}">`
            + `<span style="color:${series.color}">${escapeHTML(series.label)}</span> · <span data-sub-top-summary>${summaries.join("；")} · 并列全部保留</span>`
            + `<span class="change-amplitude-summary" data-sub-top-statistics title="占比以本组通过Top过滤的实际涨跌柱为分母，边界并列全部计入，不计平盘和缺失值。">${escapeHTML(`Top ${top.percent}% 涨跌统计：`) + counts.join(" · ") + escapeHTML(` · 合计 ${count} 根`) + directionSubStatistics(series.topStatistics)}</span>`
            + (count ? "" : '<span class="change-amplitude-summary" data-sub-top-empty>当前窗口本组无符合Top筛选的涨跌柱。</span>') + "</span>");
        }
        const state = subLegend.querySelector(".sub-legend-states");
        state.hidden = !pane.subDisplay.states || !bar || !sub.states[bar.i].labels.length;
        state.textContent = bar ? sub.states[bar.i].labels.join(" · ") : "";
        for (const [selector, field] of [[".sub-reference-toggle", "references"], [".sub-state-toggle", "states"]]) {
          const button = subLegend.querySelector(selector);
          button.setAttribute("aria-pressed", String(pane.subDisplay[field]));
          button.title = (pane.subDisplay[field] ? "隐藏" : "显示") + button.textContent;
        }
        subLegend.dataset.readingIndex = bar?.i ?? "";
      }
      for (const legend of [...subLegends.children]) if (!displaySubs.some(row => row.number === Number(legend.dataset.subPane))) legend.remove();
      displaySubs.forEach((row, index) => {
        const legend = subLegends.querySelector(`[data-sub-pane="${row.number}"]`);
        if (subLegends.children[index] !== legend) subLegends.insertBefore(legend, subLegends.children[index] || null);
      });
    }
    function summaryInformation(summary, label) {
      const magnitude = stats => [["maximum", "最大"], ["minimum", "最小"], ["average", "平均"], ["median", "中位"]]
        .map(([field, title]) => title + " " + formatSubValue(stats[field], "%")).join(" · ");
      return `<section data-change-summary="${label}"><h5>${label}统计</h5>`
        + [["up", "上涨"], ["down", "下跌"], ["flat", "平盘"]].map(([direction, title]) => {
          const stats = summary[direction];
          return `<div class="change-summary-direction ${direction}"><p>${title} ${stats.count}根 · 占比 ${percent(stats.rate)}</p>`
            + (direction !== "flat" ? `<p>${escapeHTML(magnitude(stats))}</p>` : "")
            + (summary.segments?.[direction] || []).map(segment => `<div class="change-summary-segment" data-change-segment="${direction}:${segment.lower}"><p>${escapeHTML(segment.label)}% · ${segment.count}根 · ${percent(segment.rate)}</p><p>${escapeHTML(magnitude(segment))}</p></div>`).join("") + "</div>";
        }).join("") + "</section>";
    }
    function updateSubInformation(bar) {
      for (const { number, pane, sub } of displaySubs) {
        let group = subInformation.querySelector(`[data-tooltip-sub-pane="${number}"]`);
        if (!group) {
          group = document.createElement("section"); group.className = "tooltip-sub-group";
          group.dataset.tooltipSubPane = number;
          group.innerHTML = "<h4></h4><div data-sub-current></div><div data-sub-persistent></div>";
          subInformation.append(group);
        }
        group.querySelector("h4").textContent = `副图 ${number} · ${sub.name}`;
        group.querySelector("[data-sub-current]").innerHTML = (bar ? `<p class="section-note">${bar.date} ${bar.time}</p>`
          + subReadings(bar, sub).map(reading => `<div class="tooltip-sub-reading" style="color:${reading.color || "var(--muted)"}"><span>${escapeHTML(reading.label)}</span> <b>${escapeHTML(formatSubValue(reading.value, reading.unit, reading.unsigned, sub.id) + (reading.missing || ""))}</b></div>`).join("")
          + (pane.subDisplay.states && sub.states[bar.i].labels.length ? `<p class="tooltip-sub-states">${escapeHTML(sub.states[bar.i].labels.join(" · "))}</p>` : "") : '<p class="section-note">无可见K线</p>');
        const persistent = group.querySelector("[data-sub-persistent]");
        if (group.summarySub === sub && !sub.id.startsWith("industry")) continue;
        group.summarySub = sub;
        if (sub.id === "changeAmplitude") {
          const summary = sub.overallStatistics;
          const history = sub.historyRange;
          const top = sub.topSummary;
          const directions = { up: "上涨", down: "下跌", both: "涨跌双向" };
          persistent.innerHTML = `<p class="section-note">历史 ${escapeHTML(history.start || "—")} — ${escapeHTML(history.end || "—")} · 已显示时段 · 有效 ${summary.count}根 · 缺失 ${summary.missing}根 · 原始值，含平盘</p>`
            + summaryInformation(summary, "整体")
            + (top ? `<p class="section-note">窗口 ${windowDates[0]} — ${windowDates.at(-1)} · ${directions[top.mode]} · Top ${top.percent}% · 绝对涨跌幅 ≥ ${pane.changeAmplitudeFilter.change}%</p>`
              + ["up", "down"].filter(direction => top.mode === "both" || top.mode === direction).map(direction => `<p class="section-note">${directions[direction]}排名样本 ${top[direction].total} · 保留 ${top[direction].displayed} · 截止幅度 ${formatSubValue(top[direction].cutoff === null ? null : (direction === "up" ? 1 : -1) * top[direction].cutoff, "%")}</p>`).join("")
              + summaryInformation(sub.topStatistics, "Top") : '<p class="section-note" data-top-disabled>Top 未开启</p>');
        } else if (sub.id.startsWith("industry")) {
          const point = bar && sub.industryPoints?.[bar.i], stats = point?.[sub.id === "industryChange" ? "change" : "amplitude"];
          persistent.innerHTML = `<p class="section-note">${escapeHTML(sub.industryMessage)}</p>`
            + (stats ? `<p class="section-note">覆盖 ${stats.eligible} / ${stats.total}只 · 缺失 ${stats.missing}只 · 分母为本组有效股票数</p>` : "");
        } else persistent.replaceChildren();
      }
      for (const group of [...subInformation.children]) if (!displaySubs.some(row => row.number === Number(group.dataset.tooltipSubPane))) group.remove();
      displaySubs.forEach(({ number }, index) => {
        const group = subInformation.querySelector(`[data-tooltip-sub-pane="${number}"]`);
        if (subInformation.children[index] !== group) subInformation.insertBefore(group, subInformation.children[index] || null);
      });
    }
    function hideChartCursor(clearKeyboard = true) {
      tip.style.display = "none";
      informationHint.hidden = false;
      svg.querySelector("[data-trading-connector]")?.setAttribute("display", "none");
      dateCursor?.setAttribute("display", "none");
      if (clearKeyboard) cursorKeyboard = false;
      if (clearKeyboard) cursorTradeIds = [];
      updateSubLegend();
      syncStatisticsSummary();
      syncCandleMetrics();
    }
    const slider = card.querySelector(".date-slider");
    const panel = card.querySelector(".slot-panel");
    card.querySelector(".gap-rows").addEventListener("click", event => {
      const button = event.target.closest("button[data-gap-index]");
      if (!button) return;
      activeGapId = Number(button.dataset.gapIndex);
      scheduleRender();
      plot.scrollIntoView({ block: "center" });
      plot.focus({ preventScroll: true });
    });
    let drawnWidth = 0;
    function scheduleRender() {
      if (renderFrame === null) renderFrame = requestAnimationFrame(() => { renderFrame = null; render(); });
    }
    function moveWindow(index) {
      const next = Math.max(0, Math.min(maxStart, Math.round(index)));
      if (next === windowStart) return;
      windowStart = next;
      scheduleRender();
    }
    function getDateWindow() {
      const start = dates[windowStart], end = dates[windowStart + windowDays - 1];
      return { stockKey: stock.key, period, start, end, labelStart: stock.cycles[start]?.labelStart || stock.periodStarts[start] || start,
        startIndex: windowStart, count: windowDays, total: dates.length };
    }
    card.getDateWindow = getDateWindow;
    card.getComparisonControls = () => ({ ...getDateWindow(), unit: rangeUnit, firstDate: dates[0], lastDate: dates.at(-1),
      presets: rangePresets.filter(count => count < dates.length || count >= 960 && count !== dates.length).map(count => ({ count, label: String(count),
        title: `显示${count}${rangeUnit}${count > dates.length ? "（本地仅有" + dates.length + rangeUnit + "，显示全部）" : ""}` }))
        .concat([{ count: dates.length, label: ["day", "week", "month", "cycle"].includes(period) ? String(dates.length) : "全年", title: "全部已载入行情" }]) });
    card.setComparisonPreset = count => zoomWindow(count);
    card.getComparisonContext = () => {
      const range = getDateWindow();
      const timeline = bars.slice(dateBounds.get(range.start).start, dateBounds.get(range.end).end).filter(bar => selected.has(bar.time)).map(bar => bar.date + " " + bar.time);
      return { stockKey: stock.key, stockName: stock.name, period, periodLabel, adjust: adjustment, cycleContext: stock.cycleContext, cycles: stock.cycles, timeline, dates, periodStarts: stock.periodStarts,
        fullTimeline: bars.filter(bar => selected.has(bar.time)).map(bar => bar.date + " " + bar.time) };
    };
    card.setDateWindow = (start, count) => {
      const nextCount = Math.max(1, Math.min(dates.length, Math.round(count)));
      const nextStart = Math.max(0, Math.min(dates.length - nextCount, Math.round(start)));
      if (nextCount === windowDays && nextStart === windowStart) return;
      if (drag) endDrag({ pointerId: drag.id });
      if (nextCount !== windowDays) {
        sharedWindowDays = nextCount;
        sharedWindowBars = nextCount * barsPerWindowUnit(period);
      }
      windowDays = nextCount; maxStart = dates.length - windowDays; windowStart = nextStart;
      scheduleRender();
    };
    // Presets keep the rightmost date; wheel zoom keeps the date under the pointer.
    function zoomWindow(days, anchorRatio = 1, share = true) {
      if (share) {
        sharedWindowDays = Math.max(1, Math.round(days));
        sharedWindowBars = sharedWindowDays * barsPerWindowUnit(period);
        queuePreferenceSave();
      }
      const next = Math.max(1, Math.min(dates.length, Math.round(days)));
      if (next === windowDays) return;
      if (drag) endDrag({ pointerId: drag.id });
      const anchor = windowStart + (windowDays - 1) * anchorRatio;
      windowDays = next;
      maxStart = dates.length - windowDays;
      windowStart = Math.max(0, Math.min(maxStart, Math.round(anchor - (windowDays - 1) * anchorRatio)));
      scheduleRender();
    }
    function zoomBy(factor, anchorRatio = 1) {
      const next = Math.round(windowDays * factor);
      zoomWindow(next === windowDays ? windowDays + (factor < 1 ? -1 : 1) : next, anchorRatio);
    }
    function resetZoom() {
      zoomWindow(defaultWindowDays);
      moveWindow(maxStart);
    }
    for (const button of card.querySelectorAll(".range-preset")) {
      button.addEventListener("click", () => zoomWindow(Number(button.dataset.days)));
    }
    card.querySelector(".zoom-in").addEventListener("click", () => zoomBy(1 / 1.5));
    card.querySelector(".zoom-out").addEventListener("click", () => zoomBy(1.5));
    card.querySelector(".reset-zoom").addEventListener("click", resetZoom);
    slider.addEventListener("input", () => moveWindow(Number(slider.value)));
    slider.addEventListener("pointerup", event => {
      if (event.button === 0 && event.isPrimary !== false && !slider.disabled) focusChart(slider);
    });
    card.querySelector(".first-window").addEventListener("click", () => moveWindow(0));
    card.querySelector(".previous-window").addEventListener("click", () => moveWindow(windowStart - 10));
    card.querySelector(".next-window").addEventListener("click", () => moveWindow(windowStart + 10));
    card.querySelector(".latest-window").addEventListener("click", () => moveWindow(maxStart));
    plot.addEventListener("pointerdown", event => {
      if (event.target.closest("[data-edit-sub-pane]")) return;
      if (!event.isPrimary || event.button !== 0) return;
      plot.focus({ preventScroll: true });
      if (!maxStart) return;
      suppressClick = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: windowStart, active: false, pixelsPerDay: Math.max(1, (plot.clientWidth - 78) / windowDays) };
    });
    plot.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
        if (Math.abs(dx) < 6) return;
        drag.active = true;
        suppressClick = true;
        plot.setPointerCapture(event.pointerId);
        plot.classList.add("dragging");
      }
      hideChartCursor();
      moveWindow(drag.start - dx / drag.pixelsPerDay);
    });
    function endDrag(event) {
      if (!drag || event.pointerId !== drag.id) return;
      if (plot.hasPointerCapture(event.pointerId)) plot.releasePointerCapture(event.pointerId);
      drag = null;
      plot.classList.remove("dragging");
    }
    plot.addEventListener("pointerup", endDrag);
    plot.addEventListener("pointercancel", endDrag);
    plot.addEventListener("lostpointercapture", () => { drag = null; plot.classList.remove("dragging"); });
    plot.addEventListener("click", event => {
      if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); suppressClick = false; }
    }, true);
    let wheelPixels = 0, wheelZoomPixels = 0, lastWheelTime = 0, lastWheelMode = "";
    plot.addEventListener("wheel", event => {
      const horizontal = !event.ctrlKey && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY));
      const mode = horizontal ? event.shiftKey ? "shift-pan" : "pan" : event.ctrlKey ? "zoom" : "scroll";
      if (event.timeStamp - lastWheelTime > 200 || mode !== lastWheelMode) { wheelPixels = 0; wheelZoomPixels = 0; }
      lastWheelTime = event.timeStamp;
      lastWheelMode = mode;
      const width = plot.clientWidth || plot.getBoundingClientRect().width;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
      if (horizontal) {
        const delta = event.shiftKey ? event.deltaY || event.deltaX : event.deltaX;
        if (!maxStart || !delta) return;
        event.preventDefault();
        tip.style.display = "none";
        wheelZoomPixels = 0;
        wheelPixels += delta * unit;
        // Shift-wheel moves observed dates even when one candle fills the chart.
        const stepPixels = event.shiftKey ? 40 : Math.max(1, (width - 78) / windowDays);
        const steps = Math.trunc(wheelPixels / stepPixels);
        if (steps) { wheelPixels -= steps * stepPixels; moveWindow(windowStart + steps); }
      } else if (event.ctrlKey && event.deltaY && dates.length > 1) {
        event.preventDefault();
        tip.style.display = "none";
        wheelPixels = 0;
        wheelZoomPixels += event.deltaY * unit;
        const steps = Math.trunc(wheelZoomPixels / 60);
        if (steps) {
          wheelZoomPixels -= steps * 60;
          const rect = plot.getBoundingClientRect();
          const anchor = Math.max(0, Math.min(1, (event.clientX - rect.left - 60) / Math.max(1, rect.width - 78)));
          zoomBy(Math.pow(1.25, Math.max(-6, Math.min(6, steps))), anchor);
        }
      } else {
        wheelPixels = 0;
        wheelZoomPixels = 0;
      }
    }, { passive: false });
    const toggles = new Map();
    for (const time of TIMES) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "slot-toggle";
      toggle.disabled = !slots.get(time).length;
      const shortcut = String(TIMES.indexOf(time) + 1);
      toggle.innerHTML = `<span class="slot-dot" aria-hidden="true"></span>${time}${Number(shortcut) <= 8 ? `<kbd class="slot-key" aria-hidden="true">⇧${shortcut}</kbd>` : ""}`;
      toggle.title = `显示/隐藏 ${time} 时段的 ${slots.get(time).length} 根K线` + (Number(shortcut) <= 8 ? `（快捷键 Shift+${shortcut}）` : "");
      if (Number(shortcut) <= 8) toggle.setAttribute("aria-keyshortcuts", "Shift+" + shortcut);
      toggle.addEventListener("click", () => {
        if (selected.has(time)) selected.delete(time); else selected.add(time);
        scheduleRender();
      });
      toggles.set(time, toggle);
      panel.appendChild(toggle);
    }
    card.querySelector(".show-all").addEventListener("click", () => { for (const time of TIMES) selected.add(time); scheduleRender(); });
    card.querySelector(".hide-all").addEventListener("click", () => { selected.clear(); scheduleRender(); });
    card.querySelector(".show-all").setAttribute("aria-keyshortcuts", "A");
    card.querySelector(".hide-all").setAttribute("aria-keyshortcuts", "H");
    function pinCursor(bar) {
      if (!bar || !selected.has(bar.time)) return;
      const day = dates.indexOf(barKey(bar));
      cursorKeyboard = true;
      const nextStart = day < windowStart ? day : day >= windowStart + windowDays ? day - windowDays + 1 : windowStart;
      if (nextStart !== windowStart) { cursorBarIndex = bar.i; windowStart = Math.max(0, Math.min(maxStart, nextStart)); render(); }
      else showChartCursor(bar);
      plot.focus({ preventScroll: true });
      plot.scrollIntoView({ block: "nearest" });
    }
    function moveCursor(step, count = 1) {
      if (!selected.size) { hideChartCursor(); return; }
      if (renderFrame !== null) render();
      const retained = cursorBarIndex === null ? null : bars[cursorBarIndex];
      const anchor = retained && windowDates.includes(barKey(retained)) ? retained : null;
      let index = anchor ? anchor.i : step < 0 ? windowBars.at(-1).i + 1 : windowBars[0].i - 1;
      let bar = null;
      for (let moved = 0; moved < count; moved++) {
        do { index += step; } while (index >= 0 && index < bars.length && !selected.has(bars[index].time));
        if (index < 0 || index >= bars.length) break;
        bar = bars[index];
      }
      if (!bar) {
        pinCursor(anchor);
        return;
      }
      pinCursor(bar);
    }
    function moveCursorToEdge(step) {
      if (!selected.size) { hideChartCursor(); return; }
      if (renderFrame !== null) render();
      for (let i = step > 0 ? 0 : bars.length - 1; i >= 0 && i < bars.length; i += step) {
        if (selected.has(bars[i].time)) { pinCursor(bars[i]); return; }
      }
    }
    function moveCursorDate(step) {
      if (!selected.size) { hideChartCursor(); return; }
      if (renderFrame !== null) render();
      const retained = cursorBarIndex === null ? null : bars[cursorBarIndex];
      const anchor = retained && windowDates.includes(barKey(retained)) && selected.has(retained.time) ? retained : null;
      if (!anchor) { moveCursor(step); return; }
      // Compare the same observed slot, skipping dates where that candle is missing.
      for (let i = anchor.i + step; i >= 0 && i < bars.length; i += step) {
        if (bars[i].date !== anchor.date && bars[i].time === anchor.time) { pinCursor(bars[i]); return; }
      }
      pinCursor(anchor);
    }
    card.handleShortcut = (key, shiftKey = false, { cursorCount = 1, historyEdge = false } = {}) => {
      if (key === "ArrowLeft" || key === "ArrowRight") {
        const step = key === "ArrowLeft" ? -1 : 1;
        if (shiftKey) moveWindow(windowStart + step); else moveCursor(step, cursorCount);
      } else if (historyEdge && (key === "Home" || key === "End")) {
        moveCursorToEdge(key === "Home" ? 1 : -1);
      } else if ((key === "[" || key === "]") && !shiftKey) {
        moveCursorDate(key === "[" ? -1 : 1);
      } else if (key === "p" && activeView !== "trading") {
        card.querySelector(".analysis-section").open = true;
        const current = analysisTabs.findIndex(button => button.getAttribute("aria-selected") === "true");
        activateAnalysis(analysisTabs[(current + analysisTabs.length + (shiftKey ? -1 : 1)) % analysisTabs.length].dataset.analysis);
        queuePreferenceSave();
        plot.focus({ preventScroll: true });
        card.querySelector(".analysis-panel:not([hidden])").scrollIntoView({ block: "nearest" });
      } else if (key === "Escape") {
        if (dateCursor?.getAttribute("display") !== "inline") return false;
        hideChartCursor();
      } else if (/^[1-8]$/.test(key) && shiftKey) {
        toggles.get(TIMES[Number(key) - 1])?.click();
      } else if (key === "t" && !shiftKey) {
        card.querySelector(".slot-filter").open = true;
        const target = [...toggles.values()].find(button => !button.disabled && button.getAttribute("aria-pressed") === "true") || [...toggles.values()].find(button => !button.disabled);
        target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: "nearest" });
      } else if (key === "a" || key === "h") {
        card.querySelector(key === "a" ? ".show-all" : ".hide-all").click();
      } else if (["+", "=", "-", "0", "ArrowUp", "ArrowDown"].includes(key) && (!shiftKey || key === "+")) {
        if (key === "0") resetZoom();
        else zoomBy(key === "-" || key === "ArrowDown" ? 1.5 : 1 / 1.5);
      } else {
        if (["PageUp", "PageDown"].includes(key) && !shiftKey) return false;
        const positions = { PageUp: windowStart - 10, PageDown: windowStart + 10, Home: 0, End: maxStart };
        if (!Object.hasOwn(positions, key)) return false;
        moveWindow(positions[key]);
      }
      return true;
    };

    function render() {
      viewStates.set(cacheKey, { ...viewStates.get(cacheKey), windowDays, windowStart, anchorStart: dates[windowStart] });
      queuePreferenceSave();
      if (renderFrame !== null) { cancelAnimationFrame(renderFrame); renderFrame = null; }
      tip.style.display = "none";
      informationHint.hidden = false;
      const windowKey = windowStart + ":" + windowDays;
      const windowChanged = windowKey !== lastWindowKey;
      if (windowChanged) {
        lastWindowKey = windowKey;
        windowDates = dates.slice(windowStart, windowStart + windowDays);
        windowBars = bars.slice(dateBounds.get(windowDates[0]).start, dateBounds.get(windowDates.at(-1)).end);
        const total = newSummary(), bySlot = new Map(TIMES.map(time => [time, newSummary()]));
        for (const bar of windowBars) { addSummary(total, bar); addSummary(bySlot.get(bar.time), bar); }
        windowStats = finishSummary(total);
        windowSlotStats = new Map([...bySlot].map(([time, value]) => [time, finishSummary(value)]));
      }
      const windowFirst = windowBars[0], windowLast = windowBars[windowBars.length - 1];
      if (app.querySelector(".stock-view") === card) stockComparison?.contextChanged();
      const windowGaps = priceGaps.filter(gap => gap.i >= windowFirst.i && gap.i <= windowLast.i);
      if (windowChanged) recentGaps = windowGaps.slice(-5).reverse().map((gap, index) => ({ ...gap, rank: index + 1, ...gapFillState(gap, bars, windowLast.i) }));
      if (!recentGaps.some(gap => gap.i === activeGapId)) activeGapId = null;
      card.querySelector(".gap-count").textContent = `${recentGaps.length} / ${windowGaps.length}`;
      card.querySelector(".gap-as-of").textContent = `当前窗口 · 回补状态截至 ${windowLast.date} ${windowLast.time}`;
      card.querySelector(".gap-empty").hidden = recentGaps.length > 0;
      card.querySelector(".gap-table-wrap").hidden = !recentGaps.length;
      card.querySelector(".gap-rows").innerHTML = recentGaps.map(gap => {
        const statusText = { filled: "已回补", partial: "部分回补", open: "未回补" }[gap.status];
        const detail = gap.filledAt ? `${gap.filledAt.date} ${gap.filledAt.time}` : `剩余 ${gap.remainingLower.toFixed(2)} — ${gap.remainingUpper.toFixed(2)}`;
        return `<tr data-gap-index="${gap.i}" data-gap-status="${gap.status}" class="${gap.i === activeGapId ? "gap-active" : ""}"><td><span class="gap-number gap-${gap.direction}">${gap.rank}</span>${gap.date} ${gap.time}</td><td class="gap-${gap.direction}">${gap.direction === "up" ? "↑ 向上" : "↓ 向下"}</td><td>${gap.lower.toFixed(2)} — ${gap.upper.toFixed(2)}</td><td>${gap.width.toFixed(2)}（${percent(gap.pct)}）</td><td><span class="gap-status ${gap.status}">${statusText}${gap.status === "partial" ? " " + percent(gap.fillPct) : ""}</span><small class="gap-detail">${detail}</small></td><td><button class="btn" type="button" data-gap-index="${gap.i}" aria-label="定位缺口 ${gap.rank}">定位</button></td></tr>`;
      }).join("");
      const activeGap = recentGaps.find(gap => gap.i === activeGapId);
      const location = card.querySelector(".gap-location");
      location.hidden = !activeGap;
      location.style.color = activeGap ? `var(--gap-${activeGap.direction})` : "";
      location.textContent = activeGap ? `已定位缺口 ${activeGap.rank}：${activeGap.date} ${activeGap.time} · ${activeGap.direction === "up" ? "向上" : "向下"} · ${activeGap.lower.toFixed(2)} — ${activeGap.upper.toFixed(2)} 元` : "";
      const change = windowLast.c - windowFirst.o;
      const changePct = change / windowFirst.o * 100;
      const startDate = stock.cycles[windowDates[0]]?.labelStart || stock.periodStarts[windowDates[0]] || windowDates[0];
      const rangeText = `${startDate} — ${windowDates[windowDates.length - 1]} · ${windowDays} ${longPeriod ? rangeUnit : "个交易日"}`;
      for (const range of card.querySelectorAll(".window-range")) {
        range.innerHTML = `<span class="window-range-label">当前窗口：</span><span>${startDate} — ${windowDates.at(-1)}</span><span class="window-range-count"> · ${windowDays} ${longPeriod ? rangeUnit : "个交易日"}</span>`;
        range.title = "当前窗口：" + rangeText;
      }
      card.dataset.windowStart = startDate; card.dataset.windowEnd = windowDates.at(-1);
      if (app.querySelector(".stock-view") === card) { chartMarkers.setDateRange(period === "cycle" ? { ...getDateWindow(), start: startDate.slice(0, 10), end: windowDates.at(-1).slice(0, 10) } : getDateWindow()); stockEventMarkers?.contextChanged(); }
      if (windowChanged && app.querySelector(".stock-view") === card) tradingSystem?.syncDateWindow();
      if (windowChanged) dailyReturns.setWindow(period === "cycle" ? [...new Set((stock.dailyBars || stock.baseBars).filter(bar => bar.date >= startDate.slice(0, 10) && bar.date <= windowDates.at(-1).slice(0, 10)).map(bar => bar.date))] : longPeriod && stock.dailyBars ? stock.dailyBars.filter(bar => bar.date >= startDate && bar.date <= windowDates.at(-1)).map(bar => bar.date) : windowDates);
      slider.max = maxStart;
      slider.disabled = maxStart === 0;
      slider.value = windowStart;
      slider.setAttribute("aria-valuetext", rangeText);
      card.querySelector(".zoom-size").textContent = `${windowDays} / ${dates.length} ${rangeUnit}`;
      card.querySelector(".zoom-in").disabled = windowDays === 1;
      card.querySelector(".zoom-out").disabled = windowDays === dates.length;
      card.querySelector(".reset-zoom").disabled = sharedWindowDays === defaultWindowDays && windowDays === Math.min(defaultWindowDays, dates.length) && windowStart === maxStart;
      for (const button of card.querySelectorAll(".range-preset")) button.setAttribute("aria-pressed", String(Number(button.dataset.days) === windowDays));
      card.querySelector(".first-window").disabled = windowStart === 0;
      card.querySelector(".previous-window").disabled = windowStart === 0;
      card.querySelector(".next-window").disabled = windowStart === maxStart;
      card.querySelector(".latest-window").disabled = windowStart === maxStart;
      card.querySelector(".window-metrics").innerHTML =
        metric("窗口涨跌幅", signed(changePct) + "%", "涨跌额 " + signed(change) + " 元", direction(change)) +
        metric("窗口最高 / 元", windowStats.high.toFixed(2), "当前窗口最高价") +
        metric("窗口最低 / 元", windowStats.low.toFixed(2), "当前窗口最低价") +
        metric("窗口振幅", percent((windowStats.high - windowStats.low) / windowFirst.o * 100), "相对窗口首根开盘价") +
        metric("窗口成交量 / " + volumeUnit, fmtVol(windowStats.totalVolume), "日均 " + fmtVol(windowStats.totalVolume / windowDays) + " " + volumeUnit) +
        metric("窗口最大回撤", percent(windowStats.drawdown), "按当前周期收盘价计算");
      const slotStats = windowSlotStats;
      const visible = windowBars.filter(b => selected.has(b.time));
      const summary = summarize(visible);
      const availableSelected = TIMES.filter(time => selected.has(time) && slots.get(time).length);
      card.querySelector(".visible-count").textContent = `${availableSelected.length} / ${TIMES.length} 个 · ${visible.length} / ${windowBars.length} 根`;
      for (const [time, toggle] of toggles) toggle.setAttribute("aria-pressed", String(selected.has(time) && !toggle.disabled));
      card.querySelector(".selection-stats").innerHTML =
        metric("上涨占比", percent(summary.upRate), `涨 ${summary.up} · 跌 ${summary.down} · 平 ${summary.flat}`, "", "selection-metric") +
        metric("平均涨跌幅", summary.avgReturn === null ? "—" : signed(summary.avgReturn) + "%", "已选K线的算术平均", direction(summary.avgReturn), "selection-metric") +
        metric("平均振幅", percent(summary.avgAmplitude), `已选 ${summary.count} 根K线`, "", "selection-metric") +
        metric("已选成交量 / " + volumeUnit, fmtVol(summary.totalVolume), "每根平均 " + (summary.avgVolume === null ? "—" : fmtVol(summary.avgVolume)) + " " + volumeUnit, "", "selection-metric");
      card.querySelector(".slot-stats-body").innerHTML = TIMES.map(time => {
        const s = slotStats.get(time);
        return `<tr class="${selected.has(time) ? "" : "excluded"}"><td>${time}<span class="row-state">${s.count ? selected.has(time) ? "已显示" : "已隐藏" : "无数据"}</span></td><td>${s.count}</td><td><span class="up">${s.up}</span> / <span class="down">${s.down}</span> / ${s.flat}</td><td>${percent(s.upRate)}</td><td class="${direction(s.avgReturn)}">${s.avgReturn === null ? "—" : signed(s.avgReturn) + "%"}</td><td>${percent(s.avgAmplitude)}</td><td>${s.avgVolume === null ? "—" : fmtVol(s.avgVolume)}</td></tr>`;
      }).join("");
      drawChart(visible);
      dailyReturns.setSegments(window.dailyReturnStats.splitMarkerIntervals(dates, [...referenceMarkers.keys()]));
    }

    function drawChart(visible) {
      syncIndustry();
      const costs = chartCosts.getSnapshot();
      const { subPanes, activeSubPane, subIndicator, subDisplay, changeAmplitudeFilter, changeAmplitudeTop, rangeReturnTop,
        candleStyle, showBackgroundBlocks, markerStyle, markerStyles, events, ...calculationSettings } = chartSettings;
      const backgroundDisplay = showBackgroundBlocks ? "inline" : "none";
      const backgroundButton = card.querySelector("[data-chart-backgrounds]");
      backgroundButton.setAttribute("aria-pressed", String(showBackgroundBlocks));
      backgroundButton.textContent = "背景色块：" + (showBackgroundBlocks ? "开" : "关");
      const mainGroups = new Set(chartSettings.overlays.map(indicatorParameters.groupFor).filter(Boolean));
      calculationSettings.dailyParameters = Object.fromEntries(Object.entries(chartSettings.dailyParameters).filter(([group]) => mainGroups.has(group)));
      calculationSettings.periodOverrides = Object.fromEntries(Object.entries(chartSettings.periodOverrides).map(([frame, groups]) =>
        [frame, Object.fromEntries(Object.entries(groups).filter(([group]) => mainGroups.has(group)))]));
      const settingsKey = JSON.stringify(calculationSettings) + ":" + (chartSettings.overlays.includes("chipCost") ? costs.revision : 0);
      if (indicatorKey !== settingsKey) {
        indicatorData = indicators.calculateMain(bars, chartSettings, { times: TIMES, recordBars: stock.dailyBars, chipRows: costs.key === stock.key ? costs.rows : [], period }); indicatorKey = settingsKey;
      }
      displaySubs = subPanes.flatMap((pane, index) => {
        if (!pane.visible) return [];
        const group = indicatorParameters.groupFor(pane.subIndicator);
        const key = JSON.stringify([index, pane.subIndicator, group ? indicatorParameters.resolveParameters(pane, period)[group] : null, pane.changeAmplitudeFilter, chartSettings.priceSources]);
        const cacheId = index + ":" + pane.subIndicator, cached = subCache.get(cacheId);
        let sub = cached?.key === key ? cached.sub : null;
        if (!sub) { sub = indicators.calculateSub(bars, pane, { times: TIMES, period, priceSources: chartSettings.priceSources }); subCache.set(cacheId, { key, sub }); }
        if (sub.id.startsWith("industry")) {
          const { result, message } = industryBreadth.snapshot();
          sub = { ...sub, industryMessage: message,
            industryPoints: bars.map(bar => result?.points.get(window.KlineIndustryBreadth.pointKey(bar.date, bar.time, period)) || null) };
          const kind = sub.id === "industryChange" ? "change" : "amplitude";
          sub.histograms = (kind === "change" ? ["up", "down"] : ["amplitude"]).flatMap(direction => indicators.breadthThresholds.map((threshold, i) => ({
            key: direction + i, label: `${direction === "up" ? "涨幅 >" : direction === "down" ? "跌幅 < −" : "振幅 >"} ${threshold}%`,
            color: { up: ["#72323a", "#a9434c", "#d75260", "#fa6b79", "#ffacb6"], down: ["#1c5046", "#23755f", "#2da77b", "#40d39a", "#92ffd0"], amplitude: ["#665615", "#9a7a13", "#c6a418", "#f3cf35", "#fff39a"] }[direction][i],
            values: sub.industryPoints.map(point => Number.isFinite(point?.[kind].rates[direction][i]) ? (direction === "down" ? -1 : 1) * point[kind].rates[direction][i] : null),
            industryDirection: direction, threshold
          })));
        }
        const visibleIndices = visible.map(bar => bar.i);
        const filtered = sub.id === "changeAmplitude"
          ? indicators.filterChangeAmplitudeTop(sub, pane.changeAmplitudeTop, visibleIndices)
          : sub.id === "rangeReturn" ? indicators.filterRangeReturnTop(sub, pane.rangeReturnTop, visibleIndices) : sub;
        if (sub.id === "changeAmplitude") {
          const timeKey = [...selected].sort().join(",");
          if (!wholeStatistics.has(timeKey)) {
            const indices = bars.filter(bar => selected.has(bar.time)).map(bar => bar.i);
            wholeStatistics.set(timeKey, { summary: indicators.summarizeChangeAmplitude(sub.rawValues.change, indices, true),
              start: indices.length ? bars[indices[0]].date + " " + bars[indices[0]].time : null,
              end: indices.length ? bars[indices.at(-1)].date + " " + bars[indices.at(-1)].time : null });
            while (wholeStatistics.size > 16) wholeStatistics.delete(wholeStatistics.keys().next().value);
          }
          const overall = wholeStatistics.get(timeKey);
          filtered.overallStatistics = overall.summary; filtered.historyRange = overall;
        }
        return [{ number: index + 1, pane, sub: indicators.annotateTopSignals(bars, sub, filtered, selected, stock.signalContext) }];
      });
      renderSubPaneControls(card);
      const legend = card.querySelector(".indicator-legend");
      legend.hidden = !indicatorData.overlays.length;
      legend.innerHTML = indicatorData.overlays.map(line =>
        `<span style="color:${line.color}">${escapeHTML(line.label + (line.warnings?.length ? " · " + line.warnings.join("；") : ""))}${line.key.startsWith("gmmaLong") ? "（虚线）" : ""}</span>`).join("");
      const tradingMainKinds = ["sma", "ema", "wma", "hma", "dema", "tema", "regression", "vwma", "bbi", "boll", "donchian", "highest", "lowest", "chandelier"];
      const tradingLines = tradingResult ? window.KlineTradingEngine.catalog(tradingResult.strategy, period).filter(row => Object.hasOwn(tradingResult.series, row.key) && tradingMainKinds.includes(row.kind)).map((row, i) => ({
        key: row.key, label: "策略 " + row.label, values: tradingResult.series[row.key], color: ["#f5f5f5", "#ffd000", "#da48d6", "#23dc87"][i % 4] })) : [];
      if (tradingResult?.series["supertrend:line"]) for (const [direction, label, color] of [[1, "上", "#f5f5f5"], [-1, "下", "#ffd000"]]) tradingLines.push({
        key: "supertrend:" + direction, label: "策略 Supertrend " + label, color,
        values: tradingResult.series["supertrend:line"].map((value, i) => tradingResult.series["supertrend:direction"]?.[i] === direction ? value : null) });
      if (tradingResult) { legend.hidden = false; legend.innerHTML += tradingLines.map(line => `<span style="color:${line.color}">${escapeHTML(line.label)}</span>`).join("") + `<span class="indicator-tip">${indicators.markerStyleFor(chartSettings, "signal") === "line" ? "虚线" : "空心" + indicators.markerStyleNames[indicators.markerStyleFor(chartSettings, "signal")]} 收盘信号 · B 买入成交 · S 卖出成交 · 点击查看单笔净收益</span>`; }
      const waiting = chartSettings.overlays.filter(kind => kind !== "chipCost" && indicatorData.overlays.some(line => line.key.startsWith(kind) && !line.values.some(Number.isFinite)));
      if (waiting.length) legend.innerHTML += '<span class="indicator-tip">' + waiting.map(key => mainLabels[key]).join(" / ") + '：历史样本不足，等待暖机</span>';
      const recordLegend = card.querySelector(".record-legend");
      const priceTypes = chartSettings.records.types.filter(type => !type.startsWith("volume"));
      const volumeTypes = chartSettings.records.types.filter(type => type.startsWith("volume"));
      recordLegend.hidden = !showBackgroundBlocks || !chartSettings.records.enabled || (!priceTypes.length && !volumeTypes.length);
      recordLegend.innerHTML = '<span>背景：</span>' + Object.entries(indicators.recordTypes).filter(([type]) => chartSettings.records.types.includes(type)).map(([type, value]) =>
        `<span title="${type.startsWith("volume") ? "副图量能背景" : "主图价格背景"}"><i style="background:${value.color}"></i>${value.label}</span>`).join("")
        + priceTypes.map(type => `<span class="record-range-chip">${indicators.recordTypes[type].label} ${chartSettings.records.priceRanges[type].min}—${chartSettings.records.priceRanges[type].max}${indicators.recordUnit(period)}</span>`).join("")
        + volumeTypes.map(type => `<span class="record-range-chip">${indicators.recordTypes[type].label} ${chartSettings.records.volumeRanges[type].min}—${chartSettings.records.volumeRanges[type].max}日</span>`).join("")
        + (priceTypes.length ? '<span class="record-depth-note">价格色阶：</span>' + [3, 20, 60, 240].map(n =>
          `<span class="price-record-depth-chip">${recordDepthSwatch(n, priceTypes)}${n}${indicators.recordUnit(period)}</span>`).join("") : "")
        + (volumeTypes.length ? '<span class="record-depth-note">日量能色阶：</span>' + [3, 20, 60, 240].map(n =>
          `<span class="record-depth-chip" data-record-depth-period="${n}" title="${n}日量能背景深度">${recordDepthSwatch(n, volumeTypes)}${n}日</span>`).join("") : "");
      const standardColor = chartSettings.colorMode === "previousClose";
      card.querySelector(".candle-style-legend").textContent = "K线：" + indicators.candleStyleNames[chartSettings.candleStyle] + (chartSettings.colorStyle === "whole" && !["openingTrend", "openVsPreviousOpen", "openVsPreviousClose"].includes(chartSettings.colorMode) ? " · 整根按" + indicatorParameters.priceSummary(chartSettings, "color") : "");
      card.querySelector(".candle-style-legend").title = indicators.candleStyleDescriptions[chartSettings.candleStyle];
      const openingComparison = ["openVsPreviousOpen", "openVsPreviousClose"].includes(chartSettings.colorMode);
      const openingTrend = chartSettings.colorMode === "openingTrend";
      const openingVsClose = chartSettings.colorMode === "openVsPreviousClose";
      const colorLabels = indicators.colorLabelsForPeriod(period), closeLabel = longPeriod ? colorLabels.previousClose : "昨收";
      const openingReferenceLabel = openingVsClose ? closeLabel : colorLabels.previousOpen.replace(/价$/, "");
      card.querySelector(".up-dot").parentElement.lastChild.nodeValue = openingComparison ? "开盘高于" + openingReferenceLabel : standardColor ? "高于" + closeLabel : "高于基准";
      card.querySelector(".down-dot").parentElement.lastChild.nodeValue = openingComparison ? "开盘低于" + openingReferenceLabel : standardColor ? "低于" + closeLabel : "低于基准";
      card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "等于基准 / 缺基准";
      card.querySelector(".color-depth-dot").parentElement.title = (openingComparison ? "按本周期开盘相对上一周期" + (openingVsClose ? "收盘" : "开盘") : "按价格相对当前配色基准") + "的幅度连续加深，20%及以上为最深色";
      card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = standardColor || openingVsClose || longPeriod && chartSettings.colorMode.startsWith("first")
        ? (longPeriod ? closeLabel : "每日昨收") : closeLabel + " / "
          + (chartSettings.colorMode.startsWith("first") ? "首根基准" : colorLabels[openingComparison ? "previousOpen" : chartSettings.colorMode].replace(/价$/, ""));
      for (const dot of [".gap-up-dot", ".gap-down-dot"]) card.querySelector(dot).parentElement.hidden = !showBackgroundBlocks;
      for (const dot of [".up-dot", ".down-dot"]) card.querySelector(dot).parentElement.hidden = openingTrend;
      let trendLegend = card.querySelector(".opening-trend-legend");
      if (!trendLegend) {
        trendLegend = document.createElement("span"); trendLegend.className = "opening-trend-legend";
        trendLegend.innerHTML = indicators.openingTrendOrder.map(kind => {
          const palette = OPENING_TREND_COLORS[kind];
          return `<span data-opening-trend-legend="${kind}" title="${indicators.openingTrendNames[kind]}：按收盘相对本周期开盘的绝对幅度连续加深，20%及以上最深"><i style="background:linear-gradient(90deg, ${palette[0]}, ${palette.at(-1)})"></i>${indicators.openingTrendNames[kind]}</span>`;
        }).join("");
        card.querySelector(".chart-legend").prepend(trendLegend);
      }
      trendLegend.hidden = !openingTrend;
      for (const item of trendLegend.children) item.hidden = !chartSettings.openingTrends.includes(item.dataset.openingTrendLegend);
      card.querySelector(".color-depth-dot").style.background = "";
      card.querySelector(".color-depth-dot").parentElement.hidden = openingTrend;
      if (openingTrend) {
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = chartSettings.openingTrends.length
          ? "未选中 / 平开／持平 / 缺数据（灰色）" : "未选择开盘走势，全部灰色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel + " / " + colorLabels.todayOpen.replace(/价$/, "");
      }
      card.querySelector(".chart-help").textContent = "双击放大/还原整个图表 · ←/→游标 · Ctrl/⌘+←/→快移10根（加Shift为50根） · [/]同一时段跨日 · Shift+滚轮横移 · Ctrl+滚轮缩放 · ↑/↓缩放 · PgUp/PgDn切股 · 1–8周期 · Alt+1～9副图显隐 · Esc关闭 · ?帮助";
      let nodeCursor = 0;
      const keep = new Set();
      const compact = activeView === "trading" && !tradingChartExpanded, full = document.fullscreenElement === chartPanel;
      const W = Math.max(280, Math.round(plot.getBoundingClientRect().width) || 1200), baseH = full ? Math.max(360, window.innerHeight - 220)
        : compact ? window.innerWidth <= 620 ? 480 : 640 : window.innerWidth <= 620 ? activeView === "trading" ? 640 : 560
          : activeView === "trading" ? Math.min(940, Math.max(760, window.innerHeight - 170)) : Math.min(880, Math.max(680, window.innerHeight - 170));
      const PL = 60, PR = 18, PT = 24, PB = 30;
      drawnWidth = W;
      const volH = Math.min(140, Math.max(100, Math.round(baseH * .19))), priceH = baseH - PT - PB - 42 - volH;
      const H = baseH + (displaySubs.length - 1) * (42 + volH), volTop = PT + priceH + 42;
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.style.height = H + "px"; svg.dataset.priceHeight = priceH; svg.dataset.subHeight = volH;
      const subToolbar = card.querySelector(".sub-chart-toolbar");
      for (const button of card.querySelectorAll("[data-chart-sub]")) button.setAttribute("aria-pressed", String(button.dataset.chartSub === chartSettings.subIndicator));
      for (const button of card.querySelectorAll("[data-chart-overlay]")) button.setAttribute("aria-pressed", String(button.dataset.chartOverlay === "none" ? !chartSettings.overlays.length : chartSettings.overlays.includes(button.dataset.chartOverlay)));
      if (visibleSubSelection !== chartSettings.subIndicator) {
        revealIndicatorButton(subToolbar.querySelector(`[data-chart-sub="${chartSettings.subIndicator}"]`));
        visibleSubSelection = chartSettings.subIndicator;
      }
      if (visibleOverlaySelection.join(",") !== chartSettings.overlays.join(",")) {
        const key = chartSettings.overlays.find(value => !visibleOverlaySelection.includes(value)) || chartSettings.overlays.at(-1) || "none";
        revealIndicatorButton(card.querySelector(`[data-chart-overlay="${key}"]`));
        visibleOverlaySelection = [...chartSettings.overlays];
      }
      const expand = card.querySelector(".trading-chart-expand"); expand.hidden = activeView !== "trading";
      expand.setAttribute("aria-expanded", String(tradingChartExpanded)); expand.textContent = tradingChartExpanded ? "收起K线" : "展开K线";
      card.querySelector(".chart-fullscreen").textContent = full ? "退出全屏" : "全屏";
      const slot = (W - PL - PR) / windowBars.length, bw = Math.max(.3, slot * .62);
      const firstIndex = windowBars[0].i;
      const baselines = new Map(windowDates.map(day => {
        const bar = windowBars[dateBounds.get(day).start - firstIndex];
        return [day, longPeriod ? bar.previousPeriodClose : bar.previousClose];
      }));
      const logarithmic = priceScale === "log", validPrice = value => Number.isFinite(value) && (!logarithmic || value > 0);
      const baselinePrices = [...baselines.values(), ...windowBars.flatMap(bar => {
        const reference = indicatorData.references[bar.i]; return [reference.value, reference.openingValue];
      })].filter(validPrice);
      let priceLow = Math.min(windowStats.low, ...recentGaps.map(gap => gap.lower), ...baselinePrices);
      let priceHigh = Math.max(windowStats.high, ...recentGaps.map(gap => gap.upper), ...baselinePrices);
      for (const line of indicatorData.overlays) for (const bar of windowBars) {
        const value = line.values[bar.i];
        if (validPrice(value)) { priceLow = Math.min(priceLow, value); priceHigh = Math.max(priceHigh, value); }
      }
      for (const line of tradingLines) for (const bar of windowBars) {
        const value = line.values[bar.i];
        if (validPrice(value)) { priceLow = Math.min(priceLow, value); priceHigh = Math.max(priceHigh, value); }
      }
      const toScale = value => logarithmic ? (value > 0 ? Math.log(value) : NaN) : value;
      const fromScale = value => logarithmic ? Math.exp(value) : value;
      const scaleLow = toScale(priceLow), scaleHigh = toScale(priceHigh);
      const pad = (scaleHigh - scaleLow) * .06 || (logarithmic ? Math.log1p(.01) : priceHigh * .01);
      const lower = scaleLow - pad, upper = scaleHigh + pad, lo = fromScale(lower), hi = fromScale(upper);
      const py = p => PT + (upper - toScale(p)) / (upper - lower) * priceH;
      svg.dataset.priceScale = priceScale;
      const x = i => PL + (i - firstIndex + .5) * slot;
      chartGeometry = { width: W, height: H, left: PL, right: W - PR, top: PT, bottom: H - PB, slot, firstIndex };
      function el(tag, attrs, text, identity, parent = svg) {
        const key = identity || "decoration:" + tag + ":" + nodeCursor++;
        keep.add(key);
        let node = chartNodes.get(key);
        if (!node) { node = document.createElementNS("http://www.w3.org/2000/svg", tag); chartNodes.set(key, node); parent.appendChild(node); }
        for (const attribute of [...node.attributes]) if (!(attribute.name in attrs)) node.removeAttribute(attribute.name);
        for (const [name, value] of Object.entries(attrs)) if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value);
        if (text !== undefined && node.textContent !== String(text)) node.textContent = text;
        return node;
      }
      const recordGroup = el("g", { "pointer-events": "none", display: backgroundDisplay, "aria-hidden": !showBackgroundBlocks,
        "data-background-layer": "records", "aria-label": "当前周期新高新低与日量能背景" }, undefined, "record:group");
      const recordLabelGroup = el("g", { "pointer-events": "none", display: backgroundDisplay, "aria-hidden": !showBackgroundBlocks,
        "data-background-layer": "record-labels", "aria-label": "背景实际周期标签" }, undefined, "record:labels");
      function drawRecord(type, n, day, at, left, width, index = null) {
        const value = indicators.recordTypes[type], isVolume = type.startsWith("volume"), atBottom = type === "high";
        const range = (isVolume ? chartSettings.records.volumeRanges : chartSettings.records.priceRanges)[type];
        const paneHeight = isVolume ? volH : priceH, paneTop = isVolume ? volTop : PT;
        const laneHeight = paneHeight * (isVolume ? indicators.recordHeightRatio(n, range) : indicators.recordHeightRatio(n, range, 20 / paneHeight, .8));
        const top = paneTop + (atBottom ? paneHeight - laneHeight : 0);
        const attrs = { "data-record-day": day, "data-record-at": at, "data-record-type": type, "data-record-period": n, "data-record-panel": isVolume ? "sub" : "price" };
        if (index !== null) attrs["data-record-index"] = index;
        el("rect", { x: left, y: top, width, height: laneHeight, fill: value.color, "fill-opacity": indicators.recordOpacity(n),
          ...attrs }, undefined, "record:bg:" + at + ":" + type, recordGroup);
        if (width >= 24) el("text", { x: left + 4, y: atBottom ? top + laneHeight - 2 : top + Math.min(13, laneHeight - 2), fill: value.color, "fill-opacity": .8, "font-size": 10,
          stroke: "var(--panel)", "stroke-width": 2, "stroke-linejoin": "round", "paint-order": "stroke",
          "data-record-label": type, "data-record-label-day": day, "data-record-label-at": at, "aria-label": n + (isVolume ? "日" : indicators.recordUnit(period)) + value.label },
          String(n), "record:label:" + at + ":" + type, recordLabelGroup);
      }
      for (const bar of windowBars) {
        if (!selected.has(bar.time)) continue;
        const triggers = indicatorData.priceRecords[bar.i];
        for (const type of ["high", "low"]) if (triggers[type] !== null) {
          drawRecord(type, triggers[type], bar.date, bar.date + " " + bar.time, PL + (bar.i - firstIndex) * slot, slot, bar.i);
        }
      }
      for (const day of windowDates) {
        const triggers = indicatorData.records.get(day);
        if (!triggers) continue;
        const bound = dateBounds.get(day), left = PL + (bound.start - firstIndex) * slot, width = (bound.end - bound.start) * slot;
        for (const type of ["volumeLow", "volumeHigh"]) {
          if (triggers[type] !== null && displaySubs.length) drawRecord(type, triggers[type], day, day, left, width);
        }
      }
      for (let g = 0; g <= 4; g++) {
        const price = fromScale(lower + (upper - lower) * g / 4), y = py(price);
        el("line", { x1: PL, y1: y, x2: W - PR, y2: y, class: "grid-line" });
        el("text", { x: PL - 10, y: y + 3, "text-anchor": "end", class: "axis-text", "data-price-axis-tick": price }, price.toFixed(2));
      }
      el("text", { x: PL, y: 12, class: "axis-text", "data-price-axis-label": "" }, logarithmic ? "价格 / 元 · 对数" : "价格 / 元");
      svg.setAttribute("aria-label", stock.name + periodLabel + "K线" + (logarithmic ? " · 对数价格坐标" : "") + displaySubs.map(row => " · 副图 " + row.number + " " + row.sub.name).join(""));
      const dateStep = Math.max(1, Math.ceil(windowDates.length / Math.max(2, Math.floor((W - PL - PR) / 80))));
      windowDates.forEach((date, di) => {
        const gx = PL + (dateBounds.get(date).start - firstIndex) * slot;
        el("line", { x1: gx, y1: PT, x2: gx, y2: H - PB, class: "grid-line", "stroke-dasharray": "2,5" });
        if (di % dateStep === 0) el("text", { x: gx + 2, y: H - 10, class: "axis-text" }, date.slice(5));
      });
      // Bands use full OHLC data, so toggling candles cannot invent or erase gaps.
      const gapGroup = el("g", { "pointer-events": "none", display: backgroundDisplay, "aria-hidden": !showBackgroundBlocks,
        "data-background-layer": "gaps", "aria-label": "价格缺口色块与编号" }, undefined, "gap:group");
      for (const gap of recentGaps) {
        const color = `var(--gap-${gap.direction})`;
        const gx = Math.max(PL, x(gap.i) - slot / 2);
        const right = Math.min(W - PR, x(gap.filledAt?.i ?? windowBars[windowBars.length - 1].i) + slot / 2);
        const top = py(gap.upper), bottom = py(gap.lower);
        const active = gap.i === activeGapId;
        el("rect", { x: gx, y: top, width: Math.max(1, right - gx), height: Math.max(1, bottom - top), fill: color, "fill-opacity": active ? .25 : gap.status === "filled" ? .06 : .12, stroke: color, "stroke-opacity": active ? 1 : .6, "stroke-width": active ? 2 : 1, "stroke-dasharray": "4,3", "pointer-events": "none", "data-gap-band": gap.i }, undefined, "gap:band:" + gap.i, gapGroup);
        el("text", { x: Math.min(W - PR - 20, gx + 4), y: Math.max(PT + 11, top - 4), fill: color, "font-size": 10, "font-weight": active ? 700 : 500, "pointer-events": "none", "data-gap-label": gap.i }, "#" + gap.rank, "gap:label:" + gap.i, gapGroup);
      }
      const referenceGroup = el("g", { "pointer-events": "none", "aria-label": "参考指数与行业事件标记" }, undefined, "reference:lines");
      const referenceRootGroup = el("g", { "pointer-events": "none", "aria-label": "指数与行业竖线底部标识" }, undefined, "reference:roots");
      const referenceLayers = Object.fromEntries(["index", "industry"].map(sourceType => [sourceType,
        el("g", { "data-reference-marker-layer": sourceType }, undefined, "reference:layer:" + sourceType, referenceGroup)]));
      for (const day of windowDates) {
        const marker = markerForDate(day);
        if (!marker) continue;
        const gx = x(dateBounds.get(day).start);
        for (const layer of referenceMarkerLayers(marker)) {
          const { source, sourceType } = layer;
          const markerStyle = indicators.markerStyleFor(chartSettings, sourceType);
          const shape = indicators.referenceEventShape(markerStyle, { x: gx, y: PT + 7, top: PT, bottom: H - PB, panelBottom: PT + priceH, boardId: source?.boardId, change: source?.change, color: markerSourceColor(source), up: source?.change > 0, sourceType, slotWidth: slot });
          if (!shape) continue;
          const identity = day + ":" + sourceType + ":" + markerStyle;
          const line = el(shape.tag, { ...shape.attrs, "pointer-events": "none", "data-reference-marker-date": day, "data-reference-marker-type": sourceType, "data-event-style": markerStyle }, undefined, "reference:marker:" + identity, referenceLayers[sourceType]);
          el("title", {}, day + " · " + marker.sources.map(markerSourceText).join("；") + " · " + referenceLayerBasis(layer), "reference-marker-title:" + identity, line);
          if (shape.rootMark) el(shape.rootMark.tag, { ...shape.rootMark.attrs, "data-reference-root-date": day }, shape.rootMark.text,
            "reference:root:" + identity, referenceRootGroup);
        }
      }
      const statisticsGroup = el("g", { "aria-label": "统计信息标记" }, undefined, "statistics:group");
      const visibleStatisticsBars = windowBars.filter(bar => selected.has(bar.time));
      const statisticsSelection = chartStatisticsMarkers?.selectWindow(visibleStatisticsBars.map(bar => bar.date + " " + bar.time), period) || [];
      const statisticsByIndex = new Map();
      for (const style of statisticsSelection) {
        if (!statisticsByIndex.has(style.index)) statisticsByIndex.set(style.index, []);
        statisticsByIndex.get(style.index).push(style);
      }
      for (const [index, styles] of statisticsByIndex) {
        const bar = visibleStatisticsBars[index], point = styles[0].point;
        const at = bar.date + " " + bar.time;
        const center = x(bar.i);
        const details = chartStatisticsMarkers.lines(point).join(" · ");
        const marker = el("g", { class: "statistics-candle-marker", "data-statistics-index": bar.i, "data-statistics-at": at,
          "aria-label": details + " · 点击固定详情" }, undefined, "statistics:marker:" + at, statisticsGroup);
        const hitWidth = Math.min(10, slot * .85);
        el("rect", { x: center - hitWidth / 2, y: PT, width: hitWidth,
          height: H - PB - PT, fill: "transparent", "pointer-events": "all",
          "data-statistics-marker-hit": at }, undefined, "statistics:hit:" + at, marker);
        for (const style of styles) {
          const configuredStyle = indicators.markerStyleFor(chartSettings, style.kind);
          const layout = chartStatisticsMarkers.markerLayout(style, configuredStyle, slot);
          const lineX = center + layout.offset, identity = at + ":" + style.group;
          const markerStyle = style.rate === 0 ? "line" : configuredStyle;
          const span = indicators.signedMarkerSpan(style.rate, { top: PT, bottom: PT + priceH, zeroHeight: 2 });
          if (!span) continue;
          const headHeight = Math.min(12, span.bottom - span.top);
          const headTop = style.rate > 0 ? span.bottom - headHeight : span.top;
          const size = layout.size;
          const shape = markerStyle !== "line" ? indicators.eventShape(markerStyle, { x: lineX,
            y: style.rate > 0 ? PT + priceH - size - 2 : PT + size + 2, size, up: style.rate > 0, color: style.color,
            top: PT, bottom: PT + priceH, slotWidth: slot, value: style.rate })
            : { tag: "line", attrs: { x1: lineX, x2: lineX, y1: span.top, y2: span.bottom,
            stroke: style.color, "stroke-width": layout.width, "stroke-dasharray": "2,3", "stroke-opacity": .65,
            "vector-effect": "non-scaling-stroke" } };
          const node = el(shape.tag, { ...shape.attrs, "data-statistics-marker-at": at, "data-statistics-group": style.group,
            "data-statistics-state": style.state, "data-event-style": markerStyle }, undefined, "statistics:shape:" + identity + ":" + markerStyle, marker);
          el("title", {}, details, "statistics-marker-title:" + identity + ":" + markerStyle, node);
          if (markerStyle === "line") el("line", { x1: lineX, x2: lineX, y1: headTop, y2: style.rate > 0 ? span.bottom : span.top + headHeight,
            stroke: style.color, "stroke-width": layout.headWidth, "stroke-opacity": 1,
            "vector-effect": "non-scaling-stroke", "data-statistics-marker-head": at, "data-statistics-head-group": style.group }, undefined, "statistics:head:" + identity, marker);
        }
      }
      // A hard color boundary in price coordinates splits both body and wick.
      // Price-based depth is fixed across zoom levels and shared within each day.
      const defs = el("defs", {}, undefined, "price-paints");
      const paints = new Map();
      for (const day of windowDates) {
        const baseline = baselines.get(day);
        if (baseline === null) continue;
        const bound = dateBounds.get(day);
        const left = PL + (bound.start - firstIndex) * slot;
        const right = PL + (bound.end - firstIndex) * slot;
        const baselineY = py(baseline);
        el("line", { x1: left, x2: right, y1: baselineY, y2: baselineY, stroke: "#e4bc61",
          "stroke-width": 1, "stroke-dasharray": "4,3", "pointer-events": "none",
          "data-previous-close-day": day, "data-previous-close-value": baseline }, undefined, "decoration:previous-close-line:" + day);
        if (right - left >= 70) el("text", { x: left + 4, y: baselineY - 5, fill: "#e4bc61", "font-size": 10,
          "pointer-events": "none" }, closeLabel + " " + baseline.toFixed(2), "decoration:previous-close-label:" + day);
      }
      const colorPaintKey = bar => {
        const reference = indicatorData.references[bar.i];
        return barKey(bar) + ":" + reference.kind + (openingTrend || Object.hasOwn(reference, "comparisonValue") ? ":" + bar.i : "");
      };
      const references = new Map(windowBars.map(bar => [colorPaintKey(bar),
        { day: barKey(bar), ...indicatorData.references[bar.i] }]));
      for (const [paintKey, reference] of references) {
        const { day, value: baseline, kind } = reference;
        if (baseline === null) { paints.set(paintKey, "#91a1b8"); continue; }
        if (openingTrend) {
          const bound = dateBounds.get(day), left = PL + (bound.start - firstIndex) * slot, right = PL + (bound.end - firstIndex) * slot;
          if (reference.openingValue !== null) {
            const line = el("line", { x1: left, x2: right, y1: py(reference.openingValue), y2: py(reference.openingValue), stroke: "#69d5e5",
              "stroke-width": 1, "stroke-dasharray": "2,3", "pointer-events": "none", "data-today-open-reference-day": day,
              "data-today-open-reference-value": reference.openingValue }, undefined, "decoration:trend-opening:" + day);
            el("title", {}, reference.openingLabel + " " + reference.openingValue.toFixed(2), "trend-opening-title:" + day, line);
          }
        } else if (kind !== "previousClose" && kind !== "openVsPreviousClose") {
          const previousDay = kind.startsWith("previous") || kind === "openVsPreviousOpen", todayOpen = kind === "todayOpen";
          const bound = dateBounds.get(day), left = PL + (bound.start - firstIndex + (previousDay || todayOpen ? 0 : 1)) * slot, right = PL + (bound.end - firstIndex) * slot;
          const referencePrefix = previousDay ? "data-previous-price-reference" : todayOpen ? "data-today-open-reference" : "data-first-bar-reference";
          const line = el("line", { x1: left, x2: right, y1: py(baseline), y2: py(baseline), stroke: "#69d5e5",
            "stroke-width": 1, "stroke-dasharray": "2,3", "pointer-events": "none", [referencePrefix + "-day"]: day,
            [referencePrefix + "-value"]: baseline }, undefined, "decoration:first-reference:" + day);
          el("title", {}, reference.label + " " + baseline.toFixed(2), "first-reference-title:" + day, line);
        }
        if (openingTrend || Object.hasOwn(reference, "comparisonValue")) {
          paints.set(paintKey, colorReferenceColor(null, reference));
          continue;
        }
        const id = "previous-close-" + cacheKey.replaceAll(":", "-") + "-" + day.replaceAll(" ", "-").replaceAll(":", "-") + (kind === "previousClose" ? "" : "-" + kind);
        const gradient = el("linearGradient", { id, gradientUnits: "userSpaceOnUse", x1: 0, x2: 0,
          y1: PT, y2: PT + priceH, "color-interpolation": "sRGB", "data-color-reference-value": baseline,
          "data-color-reference-kind": kind }, undefined, "price-paint:" + paintKey, defs);
        const stops = [{ price: hi, change: (hi / baseline - 1) * 100, side: "up" }];
        for (const change of [...COLOR_LEVELS.slice(1).reverse(), 0, 0, ...COLOR_LEVELS.slice(1).map(level => -level)]) {
          const price = baseline * (1 + change / 100);
          if (price > lo && price < hi) stops.push({ price, change, side: change > 0 || (change === 0 && stops.at(-1).change > 0) ? "up" : "down" });
        }
        stops.push({ price: lo, change: (lo / baseline - 1) * 100, side: "down" });
        for (const [index, stop] of stops.entries()) {
          const offset = Math.max(0, Math.min(1, (py(stop.price) - PT) / priceH));
          el("stop", { offset, "stop-color": returnColor(stop.change, stop.side), "data-return-pct": stop.change }, undefined, "price-stop:" + paintKey + ":" + index, gradient);
        }
        paints.set(paintKey, "url(#" + id + ")");
      }
      for (const b of windowBars) {
        const display = selected.has(b.time) ? "inline" : "none";
        const reference = indicatorData.references[b.i], baseline = reference.value;
        const cx = x(b.i), y1 = py(Math.max(b.o, b.c)), y2 = py(Math.min(b.o, b.c));
        const paint = paints.get(colorPaintKey(b));
        const hollow = b.o !== b.c && (chartSettings.candleStyle === "hollow" || chartSettings.candleStyle === "upHollow" && b.c > b.o);
        const bodyHeight = Math.max(1, y2 - y1), border = hollow ? Math.min(1, bw * .25, bodyHeight * .25) : 0;
        const highY = py(b.h), lowY = py(b.l), bodyBottom = y1 + bodyHeight;
        // A stable path node keeps cached candles intact when their style changes.
        const wick = hollow ? (highY < y1 ? `M${cx},${highY}L${cx},${y1}` : "")
          + (lowY > bodyBottom ? `M${cx},${bodyBottom}L${cx},${lowY}` : "") : `M${cx},${highY}L${cx},${lowY}`;
        el("path", { d: wick, fill: "none",
          stroke: !Object.hasOwn(reference, "comparisonValue") && !openingTrend && b.h === b.l && b.h === baseline ? "#91a1b8" : paint,
          "stroke-width": 1, display, "data-candle-wick-index": b.i }, undefined, "wick:" + b.i);
        el("rect", { x: cx - bw / 2 + border / 2, y: y1 + border / 2, width: bw - border, height: bodyHeight - border,
          fill: hollow ? "none" : !Object.hasOwn(reference, "comparisonValue") && !openingTrend && b.o === b.c && b.c === baseline ? "#91a1b8" : paint,
          stroke: hollow ? paint : "none", "stroke-width": border, display, "data-candle-body-index": b.i,
          "data-color-reference-value": baseline ?? "", "data-color-reference-kind": reference.kind,
          "data-color-comparison-value": reference.comparisonValue ?? "",
          ...(openingTrend ? { "data-opening-trend": reference.trend ?? "missing", "data-opening-trend-highlighted": reference.highlighted } : {}) }, undefined, "body:" + b.i);
        if (period === "cycle" && Number.isInteger(b.cycle?.observedCount) && b.cycle.observedCount > 0) {
          const count = String(b.cycle.observedCount), fontSize = Math.min(12, (bw - 2) / (count.length * .62));
          el("text", { x: cx, y: (y1 + y2) / 2, "text-anchor": "middle", "dominant-baseline": "central",
            fill: "#fff", stroke: "#101824", "stroke-width": 1.8, "paint-order": "stroke", "font-weight": 700,
            "font-size": Math.max(8, fontSize), "pointer-events": "none", display: fontSize >= 8 ? display : "none",
            "data-cycle-candle-count-index": b.i, "aria-label": "包含" + count + "根原始K线" }, count, "cycle-count:" + b.i);
        }
        el("rect", { x: PL + (b.i - firstIndex) * slot, y: PT, width: slot, height: H - PB - PT, fill: "transparent", display,
          "data-bar-index": b.i, "data-date": b.date, "data-time": b.time }, undefined, "hit:" + b.i);
      }
      function linePath(values, project, step = false, filterSlots = false) {
        let path = "", connected = false, previousY = null;
        for (const bar of windowBars) {
          const value = values[bar.i];
          if (!Number.isFinite(value) || filterSlots && !selected.has(bar.time)) { connected = false; continue; }
          const projected = project(value);
          if (!Number.isFinite(projected)) { connected = false; continue; }
          if (step && connected) path += "L" + x(bar.i).toFixed(2) + "," + previousY;
          path += (connected ? "L" : "M") + x(bar.i).toFixed(2) + "," + projected.toFixed(2);
          previousY = projected.toFixed(2);
          connected = true;
        }
        return path;
      }
      for (const line of indicatorData.overlays) el("path", { d: linePath(line.values, py, line.step), fill: "none", stroke: line.color,
        "stroke-width": line.key.startsWith("gmma") ? 1 : 1.4, "stroke-opacity": line.key.startsWith("gmma") ? .7 : .95,
        "stroke-dasharray": line.dash || "none",
        "pointer-events": "none", "data-main-indicator": line.key }, undefined, "overlay:" + line.key);
      for (const line of tradingLines) el("path", { d: linePath(line.values, py), fill: "none", stroke: line.color, "stroke-width": 1.5,
        "stroke-dasharray": "4,2", "pointer-events": "none", "data-strategy-series": line.key }, undefined, "strategy:" + line.key);
      if (chartSettings.events.enabled) {
        const core = window.KlineIndicatorStats, settings = chartSettings.events;
        const key = JSON.stringify([chartSettings.dailyParameters, chartSettings.periodOverrides, chartSettings.priceSources, period, settings.metric, settings.lookbacks]);
        if (eventKey !== key) { eventData = core.calculate({ bars, parameters: chartSettings, period, lookbacks: settings.lookbacks, metricIds: [settings.metric] }); eventKey = key; }
        const codes = eventData.states[settings.metric], definition = eventData.metrics.find(row => row.id === settings.metric);
        if (codes) for (const bar of windowBars) {
          if (!selected.has(bar.time)) continue;
          const hits = settings.types.filter(type => codes[bar.i] & core.bits[type]); if (!hits.length) continue;
          const first = hits[0], up = ["high", "golden", "oversold", "volumeHigh"].includes(first);
          const color = indicators.recordTypes[first]?.color || (up ? "#f16b73" : "#45c791");
          const markerStyle = indicators.markerStyleFor(chartSettings, "indicator");
          const shape = indicators.eventShape(markerStyle, { x: x(bar.i), y: Math.max(PT + 7, Math.min(PT + priceH - 7, py(up ? bar.l : bar.h) + (up ? 10 : -10))),
            top: PT, bottom: PT + priceH, size: Math.min(5, Math.max(2.5, slot * .4)), color, up, slotWidth: slot });
          const node = el(shape.tag, { ...shape.attrs, "pointer-events": "none", "data-indicator-event": hits.join(","), "data-indicator-event-metric": settings.metric,
            "data-event-style": markerStyle, "data-indicator-event-index": bar.i }, undefined, `event:${bar.i}:${markerStyle}`);
          el("title", {}, `${bar.date} ${bar.time} · ${definition.name} · ${hits.map(type => core.labels[type]).join(" / ")}`, `event-title:${bar.i}:${markerStyle}`, node);
        }
      }
      if (tradingResult && (tradingDisplay.points || tradingDisplay.returns)) {
        for (const signal of tradingResult.signals) {
          if (!tradingDisplay.points) break;
          const bar = bars[signal.index];
          if (!windowDates.includes(barKey(bar)) || !selected.has(bar.time)) continue;
          const buying = signal.type === "buy", color = buying ? "#ff6b75" : "#42c7ad", y = Math.max(PT + 5, Math.min(PT + priceH - 5, py(buying ? bar.l : bar.h) + (buying ? 6 : -6)));
          const markerStyle = indicators.markerStyleFor(chartSettings, "signal");
          const shape = indicators.eventShape(markerStyle, { x: x(bar.i), y, top: PT, bottom: PT + priceH, size: 3, color, up: buying, hollow: true, slotWidth: slot });
          const signalIdentity = "trade:signal:" + bar.i + ":" + (signal.baseIndex ?? signal.index) + ":" + signal.type + ":" + markerStyle;
          const node = el(shape.tag, { ...shape.attrs, "pointer-events": "none", "data-trading-signal": signal.type, "data-trading-index": bar.i, "data-event-style": markerStyle }, undefined, signalIdentity);
          const description = (buying ? "买入" : "卖出") + "信号 · " + signal.date + " " + signal.time
            + (period === "cycle" && signal.evaluatedCycleIndex !== null ? " · 依据已确认段 " + (signal.evaluatedCycleIndex + 1) : "")
            + " · " + (signal.status === "pending" ? "待执行" : "次根基础K线开盘已执行" + (signal.executionAt ? " " + signal.executionAt : ""));
          node.setAttribute("aria-label", description);
          el("title", {}, description, signalIdentity + ":title", node);
        }
        const markerGroups = new Map(), returnsBounds = [];
        for (const trade of tradingResult.trades) for (const [type, index] of [["buy", trade.buyIndex], ["sell", trade.sellIndex]]) {
          if (index === null || index === undefined || (type === "sell" && trade.status !== "closed")) continue;
          const bar = bars[index]; if (!bar || !windowDates.includes(barKey(bar)) || !selected.has(bar.time)) continue;
          const buying = type === "buy", color = buying ? "#ff6b75" : "#42c7ad", y = Math.max(PT + 12, Math.min(PT + priceH - 12, py(buying ? bar.l : bar.h) + (buying ? 17 : -17)));
          const center = x(index), size = Math.min(4, Math.max(2, slot * .4));
          if (tradingDisplay.points) {
            const markerStyle = indicators.markerStyleFor(chartSettings, "trade");
            const shape = indicators.eventShape(markerStyle, { x: center, y, top: PT, bottom: PT + priceH, size, color, up: buying, slotWidth: slot });
            const node = el(shape.tag, { ...shape.attrs, "pointer-events": "none", "data-trading-fill": type, "data-trading-index": index, "data-event-style": markerStyle, "aria-label": buying ? "买入成交" : "卖出成交" }, undefined, "trade:fill:" + trade.id + ":" + type + ":" + markerStyle);
            el("title", {}, `${buying ? "买入" : "卖出"}成交 · ${trade[type + "Date"] || bar.date} ${trade[type + "Time"] || bar.time} · ${trade[type + "Price"]}`, "trade-fill-title:" + trade.id + ":" + type + ":" + markerStyle, node);
          }
          const bucket = type + ":" + Math.floor((center - PL) / 26), group = markerGroups.get(bucket);
          if (group) { group.trades.push(trade); continue; }
          markerGroups.set(bucket, { trade, trades: [trade], type, index, center, y, color, buying });
        }
        for (const [key, item] of markerGroups) {
          const { trade, trades, type, index, center, y, color, buying } = item;
          const label = (buying ? "B" : "S") + (trades.length > 1 ? trades.length : ""), width = label.length * 7 + 10;
          const cy = Math.max(PT + 11, Math.min(PT + priceH - 11, y + (buying ? 11 : -11)));
          const cx = Math.max(PL + width / 2, Math.min(W - PR - width / 2, center));
          if (tradingDisplay.points) {
            const badge = el("g", { class: "trading-candle-marker", "data-trading-marker": type, "data-trading-index": index, "data-trading-trade": trade.id, "data-trading-trades": trades.map(trade => trade.id).join(","),
              "data-trading-count": trades.length, "aria-label": (buying ? "买入" : "卖出") + "成交 · " + bars[index].date + " " + bars[index].time + (trades.length > 1 ? " · " + trades.length + "笔" : "") }, undefined, "trade:badge:" + key);
            el("rect", { x: cx - width / 2, y: cy - 9, width, height: 18, rx: 4, fill: color, stroke: "var(--panel)", "stroke-width": 1 }, undefined, "trade:badge-bg:" + key, badge);
            el("text", { x: cx, y: cy + 3.5, "text-anchor": "middle", fill: "#fff", "font-size": 11, "font-weight": "bold" }, label, "trade:badge-text:" + key, badge);
            el("title", {}, tradingResult.strategy.name + " · " + (buying ? "买入成交 " : "卖出成交 ") + bars[index].date + (trades.length > 1 ? " · 聚合附近" + trades.length + "笔成交，放大查看" : " · 点击查看交易净收益"), "trade:badge-title:" + key, badge);
          }
          if (!buying && tradingDisplay.returns && trades.length === 1) {
            const profit = signed(trade.returnPct) + "%", labelWidth = profit.length * 6.5 + 12;
            const above = cy - 34 >= PT;
            const left = Math.max(PL, Math.min(W - PR - labelWidth, above ? cx - labelWidth / 2 : cx + width / 2 + 6)), top = above ? cy - 34 : cy - 9;
            if (returnsBounds.some(bound => left < bound.right + 4 && left + labelWidth > bound.left - 4 && top < bound.bottom + 4 && top + 18 > bound.top - 4)) continue;
            returnsBounds.push({ left, right: left + labelWidth, top, bottom: top + 18 });
            const profitColor = trade.returnPct > 0 ? "var(--up)" : trade.returnPct < 0 ? "var(--down)" : "var(--muted)";
            const marker = el("g", { class: "trading-candle-marker", "data-trading-return": trade.id, "data-trading-index": index, "data-trading-trade": trade.id }, undefined, "trade:profit:" + trade.id);
            el("rect", { x: left, y: top, width: labelWidth, height: 18, rx: 3, fill: "var(--panel)", stroke: profitColor, "stroke-width": 1 }, undefined, "trade:profit-bg:" + trade.id, marker);
            el("text", { x: left + labelWidth / 2, y: top + 12, fill: profitColor, "font-size": 10, "text-anchor": "middle", "font-weight": "bold" }, profit, "trade:profit-text:" + trade.id, marker);
          }
        }
        const linked = cursorKeyboard && tradingResult.trades.find(trade => trade.status === "closed" && (trade.buyIndex === cursorBarIndex || trade.sellIndex === cursorBarIndex));
        if (linked && windowBars.some(bar => bar.i === linked.buyIndex) && windowBars.some(bar => bar.i === linked.sellIndex)) {
          el("line", { x1: x(linked.buyIndex), y1: py(linked.buyPrice), x2: x(linked.sellIndex), y2: py(linked.sellPrice), stroke: linked.netProfit >= 0 ? "var(--up)" : "var(--down)", "stroke-width": 1, "stroke-dasharray": "3,4", opacity: .55, "pointer-events": "none", "data-trading-connector": linked.id }, undefined, "trade:connector:" + linked.id);
        }
      }
      for (const [position, { number, pane, sub }] of displaySubs.entries()) {
        const volTop = PT + priceH + 42 + position * (42 + volH);
        const paneGroup = el("g", { "data-sub-pane": number }, undefined, "pane:" + number);
        const drawElement = el;
        const paneElement = (tag, attrs, text, identity, parent = paneGroup) => drawElement(tag,
          { ...attrs, "data-sub-pane-number": number }, text, "pane:" + number + ":" + (identity || "decoration:" + nodeCursor++), parent);
        drawSubPane(paneElement);
        function drawSubPane(el) {
          const turnover = sub.id === "volume" || sub.id === "amount";
          const turnoverValue = bar => sub.id === "amount" ? bar.amount : bar.v;
          const volumeMax = windowBars.reduce((max, b) => Math.max(max, turnoverValue(b) ?? 0,
            ...sub.lines.filter(() => turnover).map(line => line.values[b.i]).filter(Number.isFinite)), 0);
          const vy = v => volTop + volH - v / (volumeMax || 1) * volH;
          const subColumns = [...(sub.dailyHistogram ? [sub.dailyHistogram] : []), ...sub.histograms];
          const subValues = sub.lines.flatMap(line => windowBars.map(bar => line.values[bar.i])).filter(Number.isFinite);
          if (sub.histogram) subValues.push(...windowBars.map(bar => sub.histogram[bar.i]).filter(Number.isFinite));
          for (const series of subColumns) subValues.push(...windowBars.map(bar => series.values[bar.i]).filter(Number.isFinite));
          const subLow = sub.bounds?.[0] ?? (sub.id === "obv" && subValues.length ? Math.min(...subValues) : Math.min(0, ...subValues, ...sub.references));
          const subHigh = sub.bounds?.[1] ?? (sub.id === "obv" && subValues.length ? Math.max(...subValues) : Math.max(1e-6, ...subValues, ...sub.references));
          const subPad = sub.bounds ? 0 : (subHigh - subLow) * .08 || Math.max(Math.abs(subHigh) * .01, 1e-6);
          const signalBand = sub.signalAnnotations?.some(Boolean) ? 20 : 0;
          const sy = value => volTop + volH - signalBand - (value - subLow + subPad) / (subHigh - subLow + 2 * subPad) * (volH - signalBand * 2);
          const subFormat = value => sub.unit === "股" || sub.id === "amount" ? (value < 0 ? "−" : "") + fmtVol(Math.abs(value)) : value.toFixed(2);
          const title = (number === chartSettings.activeSubPane ? "正在编辑副图 " : "副图 ") + number + " · "
            + (sub.id === "changeAmplitude" ? indicators.subNames[sub.id] : subLabels[sub.id] || indicators.subNames[sub.id]) + (sub.unit ? " / " + sub.unit : "");
          el("text", { x: PL, y: volTop - 9, class: "axis-text", "data-sub-indicator": sub.id, "data-edit-sub-pane": number, role: "button", tabindex: 0,
            "aria-label": title + (turnover ? "（阳线空心 · 阴线实心）" : "") }, title);
          if (turnover) el("text", { x: PL - 10, y: volTop + 8, "text-anchor": "end", class: "axis-text" }, fmtVol(volumeMax));
          else {
            for (const value of [subHigh, ["rangeReturn", "changeAmplitude", "industryChange"].includes(sub.id) ? 0 : (subHigh + subLow) / 2, subLow]) {
              el("text", { x: PL - 10, y: sy(value) + 3, "text-anchor": "end", class: "axis-text" }, subFormat(value));
            }
            for (const value of pane.subDisplay.references ? sub.references : []) {
              if (value < subLow - subPad || value > subHigh + subPad) continue;
              el("line", { x1: PL, x2: W - PR, y1: sy(value), y2: sy(value),
                class: "grid-line", "stroke-dasharray": "3,4", "data-sub-reference": value }, undefined, "decoration:sub-reference:" + value);
              el("text", { x: W - PR - 3, y: sy(value) - 3, "text-anchor": "end", class: "axis-text", "font-size": 9,
                "data-sub-reference-label": value }, subFormat(value), "decoration:sub-reference-label:" + value);
            }
          }
          el("line", { x1: PL, y1: volTop, x2: W - PR, y2: volTop, class: "grid-line" });
          if (sub.id.startsWith("industry")) for (const series of subColumns) for (const bar of visible) {
            const value = series.values[bar.i];
            if (!Number.isFinite(value) || value === 0) continue;
            const top = Math.min(sy(value), sy(0)), height = Math.abs(sy(value) - sy(0));
            el("rect", { x: x(bar.i) - bw / 2, y: top, width: bw, height, fill: series.color,
              "data-industry-bar-index": bar.i, "data-industry-direction": series.industryDirection, "data-industry-threshold": series.threshold }, undefined, "industry:" + series.key + ":" + bar.i);
          }
          if (sub.id.startsWith("industry")) for (const series of subColumns) for (const bar of visible) {
            const value = series.values[bar.i];
            if (!Number.isFinite(value) || value === 0) continue;
            const next = subColumns.find(row => row.industryDirection === series.industryDirection && row.threshold > series.threshold);
            const inner = next?.values[bar.i] ?? 0;
            const top = Math.min(sy(value), sy(inner)), height = Math.abs(sy(value) - sy(inner));
            const text = Math.abs(value).toFixed(2);
            if (height < 14 || bw < text.length * 6 + 4) continue;
            el("text", { x: x(bar.i), y: top + height / 2 + 3, "text-anchor": "middle", "font-size": 10, fill: "#fff", stroke: "#09111d", "stroke-width": 1.5,
              "paint-order": "stroke", "data-industry-label": series.key }, text, "industry-label:" + series.key + ":" + bar.i);
          }
          if (signalBand) for (const bar of visible) {
            const signal = sub.signalAnnotations[bar.i];
            if (!signal) continue;
            const width = slot * .94, left = x(bar.i) - width / 2;
            const priorText = formatSubValue(signal.priorFiveReturn, "%"), gapText = formatSubValue(signal.gapDays, "日");
            const priorNumber = Number.isFinite(signal.priorFiveReturn) ? signal.priorFiveReturn.toFixed(2) : "—";
            const gapNumber = Number.isFinite(signal.gapDays) ? String(signal.gapDays) : "—";
            const group = el("g", { "data-sub-signal-index": bar.i, "pointer-events": "none", display: backgroundDisplay,
              "aria-hidden": !showBackgroundBlocks, "data-background-layer": "sub-signals",
              "aria-label": `${bar.date} ${bar.time} · 前5日累计涨跌幅 ${priorText} · 距上次信号 ${gapText}` }, undefined, "signal:" + bar.i);
            el("title", {}, `前5日累计涨跌幅 ${priorText}${signal.priorFiveReason ? " · " + signal.priorFiveReason : ""}；距上次信号 ${gapText}${signal.gapReason ? " · " + signal.gapReason : ""}`, "signal:title:" + bar.i, group);
            for (const [kind, top, text, color] of [["prior-five", volTop, priorNumber,
              signal.priorFiveReturn > 0 ? "var(--up)" : signal.priorFiveReturn < 0 ? "var(--down)" : "var(--muted)"],
            ["gap", volTop + volH - signalBand, gapNumber, "var(--accent)"]]) {
              el("rect", { x: left, y: top + 1, width, height: signalBand - 2, rx: Math.min(2, width / 4),
                fill: color, "fill-opacity": .24, "data-sub-signal-band": kind }, undefined, "signal:bg:" + kind + ":" + bar.i, group);
              const label = el("text", { x: x(bar.i), y: top + 13, fill: color, "font-size": 10, "text-anchor": "middle",
                "data-sub-signal-label": kind }, text, "signal:label:" + kind + ":" + bar.i, group);
              const textWidth = label.getComputedTextLength?.() || text.length * 6;
              label.setAttribute("display", textWidth + 4 <= width ? "inline" : "none");
            }
          }
          for (const b of windowBars) {
            const color = colorReferenceColor(b.c, indicatorData.references[b.i]);
            const cx = x(b.i), display = selected.has(b.time) ? "inline" : "none";
            const hollowVolume = b.c > b.o;
            const turnoverAmount = turnoverValue(b);
            if (turnover && Number.isFinite(turnoverAmount)) el("rect", { x: cx - bw / 2, y: vy(turnoverAmount), width: bw, height: volTop + volH - vy(turnoverAmount),
              fill: hollowVolume ? "none" : color, stroke: hollowVolume && turnoverAmount > 0 ? color : "none", "stroke-width": 1,
              opacity: .6, display, ["data-" + sub.id + "-bar-index"]: b.i, ["data-" + sub.id + "-direction"]: direction(b.c - b.o) }, undefined, sub.id + ":" + b.i);
          }
          if (sub.histogram) for (const bar of windowBars) {
            if (!selected.has(bar.time)) continue;
            const value = sub.histogram[bar.i];
            if (!Number.isFinite(value)) continue;
            if (sub.id === "changeAmplitude" && value === 0) {
              el("line", { x1: x(bar.i) - bw / 2, x2: x(bar.i) + bw / 2, y1: sy(0), y2: sy(0),
                stroke: "var(--muted)", "stroke-width": 1, "pointer-events": "none", "data-sub-histogram-index": bar.i,
                "data-sub-change-value": value }, undefined, "sub-change-flat:" + bar.i);
              continue;
            }
            el("rect", { x: x(bar.i) - bw / 2, y: Math.min(sy(value), sy(0)), width: bw, height: Math.max(.5, Math.abs(sy(value) - sy(0))),
              fill: value >= 0 ? "var(--up)" : "var(--down)", "pointer-events": "none", "data-sub-histogram-index": bar.i,
              ...(sub.id === "changeAmplitude" ? { "data-sub-change-value": value } : {}) }, undefined, "sub-histogram:" + bar.i);
          }
          if (subColumns.length && !sub.id.startsWith("industry")) {
            const columnWidth = Math.min(16, slot * .94);
            const zeroY = sy(0);
            const columnBounds = value => value === 0 ? [zeroY - .5, zeroY + .5] : [Math.min(zeroY, sy(value)), Math.max(zeroY, sy(value))];
            // Clip covered portions so hollow short columns reveal the chart background.
            for (let index = subColumns.length - 1; index >= 0; index--) {
              const series = subColumns[index];
              const clipId = "return-clip-" + cacheKey.replaceAll(":", "-") + "-pane-" + number + "-" + series.key;
              const clip = el("clipPath", { id: clipId, clipPathUnits: "userSpaceOnUse" }, undefined, "sub-clip:" + series.key, defs);
              const group = el("g", { "clip-path": "url(#" + clipId + ")", "pointer-events": "none" }, undefined, "sub-columns:" + series.key);
              let clipPath = "";
              for (const bar of windowBars) {
                if (!selected.has(bar.time)) continue;
                const value = series.values[bar.i];
                if (!Number.isFinite(value)) continue;
                const left = x(bar.i) - columnWidth / 2, right = left + columnWidth;
                const [top, bottom] = columnBounds(value);
                let visibleTop = top, visibleBottom = bottom;
                for (let shorter = 0; shorter < index; shorter++) {
                  const coveringValue = subColumns[shorter].values[bar.i];
                  if (!Number.isFinite(coveringValue)) continue;
                  const [coverTop, coverBottom] = columnBounds(coveringValue);
                  if (coverTop >= visibleBottom || coverBottom <= visibleTop) continue;
                  if (coverTop <= visibleTop) visibleTop = Math.max(visibleTop, coverBottom);
                  if (coverBottom >= visibleBottom) visibleBottom = Math.min(visibleBottom, coverTop);
                }
                if (visibleBottom > visibleTop) clipPath += `M${left},${visibleTop}H${right}V${visibleBottom}H${left}Z`;
                const color = series.color;
                const outline = value > 0 ? Math.min(1, columnWidth / 3, (bottom - top) / 3) : 0;
                el("rect", { x: left + outline / 2, y: top + outline / 2,
                  width: columnWidth - outline, height: bottom - top - outline,
                  fill: value > 0 ? "none" : color, stroke: color, "stroke-width": outline, "pointer-events": "none",
                  "data-sub-histogram-series": series.key, "data-sub-histogram-index": bar.i,
                  "data-sub-column-width": columnWidth, "data-sub-return-period": series.period ?? "day", "data-sub-return-value": value }, undefined, "sub-histogram:" + series.key + ":" + bar.i, group);
              }
              el("path", { d: clipPath }, undefined, "sub-clip-path:" + series.key, clip);
              paneGroup.appendChild(group);
            }
          }
          for (const line of sub.lines) el("path", { d: linePath(line.values, turnover ? vy : sy, false, true), fill: "none", stroke: line.color,
            "stroke-width": 1.3, "pointer-events": "none", "data-sub-series": line.key }, undefined, "sub-line:" + line.key);
          if (sub.id === "changeAmplitude") for (const bar of windowBars) {
            if (!selected.has(bar.time)) continue;
            const value = sub.lines[0].values[bar.i];
            if (!Number.isFinite(value)) continue;
            el("circle", { cx: x(bar.i), cy: sy(value), r: Math.min(1.8, slot * .25), fill: sub.lines[0].color,
              "pointer-events": "none", "data-sub-amplitude-index": bar.i, "data-sub-amplitude-value": value }, undefined, "sub-amplitude:" + bar.i);
          }
          if (sub.id === "changeAmplitude") {
            const labels = el("g", { "pointer-events": "none" }, undefined, "sub-change-labels");
            for (const bar of windowBars) {
              const change = sub.histogram[bar.i];
              if (!selected.has(bar.time) || !Number.isFinite(change) || change === 0) continue;
              const amplitude = sub.rawValues.amplitude[bar.i];
              const top = Math.min(sy(change), sy(0)), height = Math.max(.5, Math.abs(sy(change) - sy(0)));
              const group = el("g", { "data-sub-column-index": bar.i,
                "aria-label": `${bar.date} ${bar.time} · 振幅 ${formatSubValue(amplitude, "%", true)} · 涨跌幅 ${formatSubValue(change, "%")}` },
                undefined, "sub-change-labels:" + bar.i, labels);
              let fits = height >= 28;
              for (const [kind, value, y] of [["amplitude", amplitude, top + 12], ["change", change, top + height - 4]]) {
                const text = Number.isFinite(value) ? value.toFixed(2) : "—";
                const label = el("text", { x: x(bar.i), y, fill: "#f5f8ff", stroke: "#09111d", "stroke-width": 1.5,
                  "paint-order": "stroke", "font-size": 10, "text-anchor": "middle", "data-sub-column-label": kind },
                  text, "sub-change-label:" + kind + ":" + bar.i, group);
                const textWidth = label.getComputedTextLength?.() || text.length * 6;
                fits = fits && textWidth + 4 <= bw;
              }
              group.setAttribute("display", fits ? "inline" : "none");
            }
            paneGroup.appendChild(labels);
          }
          if (!subValues.length && !(["amount", "volume"].includes(sub.id) && windowBars.some(bar => Number.isFinite(sub.id === "amount" ? bar.amount : bar.v)))) {
            const message = "副图 " + number + " · " + sub.name
            + (sub.id === "changeAmplitude" ? windowBars.some(bar => Object.values(sub.rawValues).some(values => Number.isFinite(values[bar.i])))
              ? sub.topSummary ? " · 当前窗口无符合Top筛选及阈值的数据，可调整条件或清除过滤" : " · 当前窗口数据均未达到阈值，可降低阈值或清除过滤" : " · 前收或行情缺失，无法计算涨跌幅及振幅"
              : sub.id.startsWith("industry") ? " · " + sub.industryMessage + " · 当前窗口无有效行业样本" : sub.id === "amount" ? " · 成交额数据缺失，请刷新行情或补充本地数据" : sub.id === "rangeReturn"
                ? [sub.dailyHistogram, ...sub.histograms].filter(Boolean).some(series => visible.some(bar => Number.isFinite((series.rawValues || series.values)[bar.i])))
                  ? " · 当前窗口无符合Top筛选的数据，可调整条件或清除过滤" : " · 昨收缺失或历史样本不足"
                : " · 样本不足，等待更多有效K线");
            const lines = [""]; let length = 0;
            for (const char of message) {
              const width = char.charCodeAt(0) > 255 ? 1 : .6;
              if (length + width > (W - PL - PR - 20) / 11) { lines.push(""); length = 0; }
              lines[lines.length - 1] += char; length += width;
            }
            const text = el("text", { "text-anchor": "middle", class: "axis-text", "data-sub-empty": sub.id, "pointer-events": "none" }, undefined, "sub-empty");
            lines.forEach((line, index) => el("tspan", { x: (PL + W - PR) / 2, y: volTop + volH / 2 + (index - (lines.length - 1) / 2) * 14 }, line, "sub-empty:" + index, text));
          }
        }
      }
      if (!visible.length) el("text", { x: W / 2, y: PT + priceH / 2, "text-anchor": "middle", class: "axis-text" }, "所有K线已隐藏，请选择时段或点击“全部显示”");
      const stockEventsGroup = el("g", { "data-stock-events-layer": "" }, undefined, "stock-events:layer");
      for (const marker of stockEventMarkers?.getMarkers(stock.key, bars) || []) {
        const bar = bars[marker.index];
        if (!bar || bar.i < firstIndex || bar.i > windowBars.at(-1).i || !selected.has(bar.time)) continue;
        const mx = x(bar.i) + (marker.up ? -1 : 1) * Math.min(4, slot * .2);
        const my = Math.max(PT + 8, Math.min(PT + priceH - 8, py(marker.up ? bar.l : bar.h) + (marker.up ? 12 : -12)));
        const identity = marker.at + ":" + marker.direction;
        const group = el("g", { "data-stock-event-at": marker.at, "data-stock-event-index": bar.i,
          "data-stock-event-id": marker.events[0].id, "data-stock-event-direction": marker.direction,
          "aria-label": marker.title + " · 点击纠正事件" }, undefined, "stock-events:group:" + identity, stockEventsGroup);
        const shape = indicators.eventShape(marker.style, { x: mx, y: my, top: PT, bottom: PT + priceH,
          size: 6, slotWidth: slot, up: marker.up, color: marker.color });
        if (!shape) continue;
        el(shape.tag, { ...shape.attrs, "data-event-style": marker.style, "pointer-events": "none" }, undefined, "stock-events:shape:" + identity + ":" + marker.style, group);
        el("rect", { x: mx - Math.max(6, slot * .25), y: marker.style === "line" ? PT : my - 10,
          width: Math.max(12, slot * .5), height: marker.style === "line" ? priceH : 20, fill: "transparent", class: "stock-event-hit" }, undefined, "stock-events:hit:" + identity, group);
        el("title", {}, marker.title, "stock-events:title:" + identity, group);
        const badge = (marker.events.some(event => event.major) ? "重" : "") + (marker.events.length > 1 ? marker.events.length : "");
        if (badge && slot >= 16) el("text", { x: mx + 7, y: my + 3, fill: marker.color, "font-size": 10, "pointer-events": "none" }, badge, "stock-events:count:" + identity, group);
      }
      svg.appendChild(stockEventsGroup);
      dateCursor = el("g", { class: "chart-date-cursor", display: "none", "pointer-events": "none" }, undefined, "cursor:group");
      cursorLine = el("line", { class: "chart-date-cursor-line", y1: PT, y2: H - PB }, undefined, "cursor:line", dateCursor);
      cursorBackground = el("rect", { class: "chart-date-cursor-background", y: H - PB + 3, width: 128, height: 24, rx: 4 }, undefined, "cursor:background", dateCursor);
      cursorLabel = el("text", { class: "chart-date-cursor-label", y: H - PB + 19, "text-anchor": "middle" }, undefined, "cursor:label", dateCursor);
      hideChartCursor(false);
      for (const [key, node] of chartNodes) if (!keep.has(key)) { node.remove(); chartNodes.delete(key); }
      displaySubs.forEach((row, index) => {
        const node = chartNodes.get("pane:" + row.number), at = svg.querySelectorAll(":scope > g[data-sub-pane]")[index];
        if (node !== at) svg.insertBefore(node, at || null);
      });
      // Keep gap annotations behind candles when a growing window adds nodes.
      const order = [...chartNodes].filter(([key]) => key.startsWith("decoration:") || key === "gap:group");
      for (let i = order.length - 1; i >= 0; i--) svg.insertBefore(order[i][1], svg.firstChild);
      svg.insertBefore(recordGroup, svg.firstChild);
      // Statistics need a click target above candle hit areas, below trading badges.
      svg.appendChild(statisticsGroup);
      for (const marker of svg.querySelectorAll(".trading-candle-marker")) svg.appendChild(marker);
      svg.appendChild(recordLabelGroup);
      svg.appendChild(referenceRootGroup);
      svg.appendChild(dateCursor);
      if (cursorKeyboard) showChartCursor(bars[cursorBarIndex]);
    }
    svg.addEventListener("mousemove", event => {
      if (drag?.active || !chartGeometry) { hideChartCursor(); return; }
      if (cursorKeyboard) return;
      const hit = event.target.closest("[data-bar-index], [data-statistics-index]");
      const svgRect = svg.getBoundingClientRect();
      const pointerX = (event.clientX - svgRect.left) / svgRect.width * chartGeometry.width;
      const pointerY = (event.clientY - svgRect.top) / svgRect.height * chartGeometry.height;
      const inside = pointerX >= chartGeometry.left && pointerX < chartGeometry.right
        && pointerY >= chartGeometry.top && pointerY <= chartGeometry.bottom;
      const bar = hit ? bars[Number(hit.dataset.barIndex ?? hit.dataset.statisticsIndex)] : inside
        ? windowBars[Math.floor((pointerX - chartGeometry.left) / chartGeometry.slot)] : null;
      showChartCursor(bar, event);
    });
    function showChartCursor(bar, point) {
      if (!bar || !selected.has(bar.time) || !chartGeometry || bar.i < windowBars[0].i || bar.i > windowBars.at(-1).i) { hideChartCursor(); return; }
      const resetTooltipScroll = cursorBarIndex !== bar.i || tip.style.display === "none";
      if (cursorBarIndex !== bar.i) cursorTradeIds = [];
      const pointedTrade = point?.target?.closest?.("[data-trading-marker], [data-trading-return]");
      if (pointedTrade) cursorTradeIds = (pointedTrade.dataset.tradingTrades || pointedTrade.dataset.tradingTrade || "").split(",").map(Number);
      cursorBarIndex = bar.i;
      syncStatisticsSummary(bar);
      syncCandleMetrics(bar);
      const cursorX = chartGeometry.left + (bar.i - chartGeometry.firstIndex + .5) * chartGeometry.slot;
      const labelWidth = Math.min(128, chartGeometry.right - chartGeometry.left);
      const labelX = Math.max(chartGeometry.left, Math.min(cursorX - labelWidth / 2, chartGeometry.right - labelWidth));
      dateCursor.setAttribute("display", "inline");
      dateCursor.setAttribute("data-cursor-date", bar.date);
      dateCursor.setAttribute("data-cursor-time", bar.time);
      cursorLine.setAttribute("x1", cursorX); cursorLine.setAttribute("x2", cursorX);
      cursorBackground.setAttribute("x", labelX); cursorBackground.setAttribute("width", labelWidth);
      cursorLabel.setAttribute("x", labelX + labelWidth / 2);
      cursorLabel.textContent = bar.date + " " + bar.time;
      updateSubLegend(bar);
      const previousClose = longPeriod ? bar.previousPeriodClose : bar.previousClose;
      const previousDate = longPeriod ? bar.previousPeriodCloseDate : bar.previousCloseDate;
      const closeLabel = longPeriod ? indicators.colorLabelsForPeriod(period).previousClose : "昨收";
      const yesterday = previousClose === null ? closeLabel + "缺失" : `${closeLabel} ${previousClose.toFixed(2)}（${previousDate}）<br><span class="${direction(bar.c - previousClose)}">较${closeLabel} ${signed((bar.c - previousClose) / previousClose * 100)}%</span>`;
      const colorReference = indicatorData.references[bar.i];
      const openingComparison = Object.hasOwn(colorReference, "comparisonValue"), colorChange = colorReferenceChange(bar.c, colorReference);
      const colorBasis = Object.hasOwn(colorReference, "trend") ? "<br>配色基准：" + colorReference.label
        + (colorReference.value === null ? "缺失" : " " + colorReference.value.toFixed(2)) + " · " + colorReference.openingLabel
        + (colorReference.openingValue === null ? "缺失" : " " + colorReference.openingValue.toFixed(2))
        + " · 开盘较前收 " + (colorReference.openingChange === null ? "缺失" : signed(colorReference.openingChange) + "%")
        + " · 收盘较开盘 " + (colorReference.walkChange === null ? "缺失" : signed(colorReference.walkChange) + "%")
        + " · " + (colorReference.trend === null ? "开盘走势缺失（灰色）" : indicators.openingTrendNames[colorReference.trend]
          + (colorReference.trend === "neutral" ? "（灰色）" : !colorReference.highlighted ? "（未选中，灰色）" : ""))
        : chartSettings.colorMode === "previousClose" && !openingComparison ? "" : "<br>配色基准：" + colorReference.label
        + (colorReference.value === null ? "缺失（灰色）" : " " + colorReference.value.toFixed(2))
        + (openingComparison ? " · " + colorReference.comparisonLabel + (colorReference.comparisonValue === null ? "缺失" : " " + colorReference.comparisonValue.toFixed(2)) : "")
        + (colorChange === null ? colorReference.value === null ? "" : " · 缺失（灰色）" : " · " + (openingComparison ? (["openVsPreviousOpen", "openVsPreviousClose"].includes(colorReference.kind) ? "开盘" : colorReference.comparisonLabel) + "较基准 " : "较基准 ") + signed(colorChange) + "%");
      const indicatorRows = [];
      for (const kind of chartSettings.overlays) {
        const lines = indicatorData.overlays.filter(line => line.key.startsWith(kind));
        if (kind === "gmma") {
          const bands = ["gmmaShort", "gmmaLong"].map(prefix => {
            const values = lines.filter(line => line.key.startsWith(prefix)).map(line => line.values[bar.i]).filter(Number.isFinite);
            return values.length ? Math.min(...values).toFixed(2) + "—" + Math.max(...values).toFixed(2) : "—";
          });
          const parameters = indicatorData.parameters.gmma;
          indicatorRows.push("顾比短期(" + [...new Set(parameters.short)].join("/") + ") " + bands[0]
            + " · 长期(" + [...new Set(parameters.long)].join("/") + ") " + bands[1] + " · " + indicatorParameters.priceSummary(chartSettings, "gmma"));
        } else {
          const values = lines.map(line => line.label + (line.warnings?.length ? "（" + line.warnings.join("；") + "）" : "") + " " + (Number.isFinite(line.values[bar.i]) ? line.values[bar.i].toFixed(2) : "—")).join(" · ");
          if (kind === "chipCost") indicatorRows.push((chartSettings.chipSource === "local" ? "本地估算 · " + chartSettings.chipLookback + "交易日 · " : "") + "筹码日期 " + (indicatorData.chipDates[bar.i] || "无对应数据") + (values ? " · " + values : " · 全部隐藏"));
          else indicatorRows.push(values);
        }
      }
      if (tradingResult) {
        indicatorRows.push("策略数值：" + Object.entries(tradingResult.series).map(([key, values]) => tradingResult.seriesLabels[key] + " " + (Number.isFinite(values[bar.i]) ? values[bar.i].toFixed(2) : "—")).join(" · "));
        const volumeState = tradingResult.volumeStates?.[bar.i];
        if (volumeState) indicatorRows.push("量价退出观察：" + (Number.isFinite(volumeState.ratio) ? "量/此前均量 " + volumeState.ratio.toFixed(2) + "倍" : "均量尚未完成预热")
          + (volumeState.events.length ? " · " + volumeState.events.map(type => window.KlineTradingEngine.volumeEventNames[type]).join("、") : ""));
        for (const signal of tradingResult.signals.filter(row => row.index === bar.i)) indicatorRows.push((signal.type === "buy" ? "买入" : "卖出") + "信号 · " + signal.reasons.join("、") + " · " + (signal.status === "pending" ? "待执行" : "次根开盘已执行"));
      }
      const relatedTrades = tradingResult?.trades.filter(trade => trade.buyIndex === bar.i || trade.sellIndex === bar.i || cursorTradeIds.includes(trade.id)) || [];
      const tradeTip = relatedTrades.map(trade => `<section class="trading-trade-tip"><b>${escapeHTML(tradingResult.strategy.name)} · ${trade.status === "closed" ? "已平仓" : "持仓中"}</b><div>买入成交 <button class="text-button" type="button" data-tooltip-trade-index="${trade.buyIndex}">${escapeHTML(trade.buyDate + " " + trade.buyTime)}</button> · ${trade.buyPrice.toFixed(2)}</div>${trade.status === "closed" ? `<div>卖出成交 <button class="text-button" type="button" data-tooltip-trade-index="${trade.sellIndex}">${escapeHTML(trade.sellDate + " " + trade.sellTime)}</button> · ${trade.sellPrice.toFixed(2)}</div>` : ""}<div class="${direction(trade.netProfit)}">${trade.status === "closed" ? "本笔净收益 " : "持仓浮动收益 "}${signed(trade.returnPct)}% · ${trade.status === "closed" ? "净盈亏 " : "浮动盈亏 "}${signed(trade.netProfit)}元</div><div>${trade.status === "closed" ? "退出：" + escapeHTML(trade.reason) : "末根收盘计价，未实现盈亏"}</div><div class="indicator-tip">成交价含滑点；买入费用 ${trade.buyFee.toFixed(2)}元${trade.status === "closed" ? "，卖出费用 " + trade.sellFee.toFixed(2) + "元；净收益已扣买卖费用" : "；浮动收益已计买入费用"}</div></section>`).join("");
      const indicatorTip = indicatorRows.map(row => "<br><span class=\"indicator-tip\">" + escapeHTML(row) + "</span>").join("");
      const marker = markerForDate(bar.date);
      const reference = marker ? "<br><span class=\"reference-marker-tip\">参考事件："
        + marker.sources.map(source => `<span style="color:${markerSourceColor(source)}">${escapeHTML(markerSourceText(source))}</span>`).join("<br>")
        + "<br>" + escapeHTML(referenceMarkerBasis(marker)) + "</span>" : "";
      const records = indicatorData.records.get(bar.date);
      const priceRecord = indicatorData.priceRecords[bar.i];
      const recordSourceNote = "新高来源：" + indicatorParameters.priceSummary(chartSettings, "recordHigh") + "；新低来源：" + indicatorParameters.priceSummary(chartSettings, "recordLow");
      const priceTip = ["high", "low"].filter(type => priceRecord[type] !== null).map(type =>
        `<span style="color:${indicators.recordTypes[type].color}">${priceRecord[type]}${indicators.recordUnit(period)}${indicators.recordTypes[type].label}${priceRecord.limited[type] ? "（仅验证已加载的连续有效历史）" : ""}</span>`).join(" · ");
      const recordTip = (priceTip ? "<br>价格信号：" + priceTip + "（" + recordSourceNote + "）" : "") + (records ? "<br>日量能信号：" + ["volumeLow", "volumeHigh"].filter(type => records[type] !== null).map(type =>
        `<span style="color:${indicators.recordTypes[type].color}">${records[type]}日${indicators.recordTypes[type].label}${records.limited[type] ? "（仅验证已加载的连续有效历史）" : ""}</span>`).join(" · ") : "");
      const closeButton = cursorKeyboard ? '<button class="btn tooltip-close" type="button" aria-label="关闭K线游标" title="关闭游标（Esc）">×</button>' : "";
      const statisticsPoint = chartStatisticsMarkers?.snapshot(bar.date, bar.time, period);
      const statisticsTip = statisticsPoint ? '<br><span class="statistics-marker-tip">' + chartStatisticsMarkers.lines(statisticsPoint).map(escapeHTML).join("<br>") + "</span>" : "";
      const eventLines = stockEventMarkers?.lines(stock.key, bars, bar.date + " " + bar.time) || [];
      const eventTip = eventLines.length ? '<br><span class="stock-event-tip">个股事件：' + eventLines.map(escapeHTML).join("<br>") + "</span>" : "";
      const candleTip = `开 ${bar.o.toFixed(2)}　高 ${bar.h.toFixed(2)}<br>低 ${bar.l.toFixed(2)}　收 ${bar.c.toFixed(2)}<br>${yesterday}${colorBasis}<br>本根涨跌 ${signed((bar.c - bar.o) / bar.o * 100)}%　量 ${fmtVol(bar.v)} 股${indicatorTip}${recordTip}${reference}${statisticsTip}${eventTip}`;
      const cycleDetail = bar.cycle ? `<p class="section-note cycle-reading" data-cycle-reading>${escapeHTML(bar.cycle.labelStart)} — ${escapeHTML(bar.cycle.end)} · ${bar.cycle.sourceCount}根${PERIODS[stock.meta.basePeriod]} · ${bar.cycle.direction === 1 ? "上涨段" : bar.cycle.direction === -1 ? "下跌段" : "方向未定 / 平盘"} · ${bar.cycle.confirmedAt ? "确认于 " + escapeHTML(bar.cycle.confirmedAt) : "形成中"} · 实际覆盖 ${bar.cycle.observedCount}/${bar.cycle.sourceCount}；收盘来源 ${escapeHTML(bar.cycle.actualEnd || bar.cycle.end)}；跨缺口使用实际相邻行情（${bar.cycle.calendarGaps || 0}处日历间隔，不代表缺失交易日）</p>` : "";
      tip.innerHTML = `${cycleDetail}<div class="tooltip-heading"><b>${stock.periodStarts[bar.date] ? stock.periodStarts[bar.date] + " — " : ""}${bar.date} ${bar.time} · ${periodLabel}</b>${closeButton}</div><div class="tooltip-content">${tradeTip}${tradeTip ? '<details class="trading-trade-candle-details"><summary>K线、指标与竖线</summary>' + candleTip + '</details>' : candleTip}</div>`;
      if (resetTooltipScroll) tip.scrollTop = 0;
      tip.dataset.pinned = String(cursorKeyboard);
      tip.tabIndex = cursorKeyboard ? 0 : -1;
      tip.style.display = "block";
      informationHint.hidden = true;
    }
    svg.addEventListener("mouseleave", () => { if (!cursorKeyboard) hideChartCursor(); });
    svg.addEventListener("dblclick", event => {
      if (event.button !== 0 || event.target.closest("[data-edit-sub-pane], [data-stock-event-id]") || fullscreenButton.disabled) return;
      event.preventDefault(); toggleChartFullscreen();
    });
    svg.addEventListener("click", event => {
      const stockEvent = event.target.closest("[data-stock-event-id]");
      if (stockEvent && !drag?.active) {
        cursorKeyboard = true; showChartCursor(bars[Number(stockEvent.dataset.stockEventIndex)], event);
        stockEventMarkers.open(stockEvent.dataset.stockEventId); return;
      }
      const marker = event.target.closest("[data-trading-marker], [data-trading-return]");
      if (marker && !drag?.active) {
        cursorKeyboard = true; showChartCursor(bars[Number(marker.dataset.tradingIndex)], event);
        scheduleRender(); plot.focus({ preventScroll: true }); return;
      }
      const hit = event.target.closest("[data-bar-index], [data-statistics-index]");
      if (hit && !drag?.active) {
        cursorKeyboard = true; showChartCursor(bars[Number(hit.dataset.barIndex ?? hit.dataset.statisticsIndex)], event);
        plot.focus({ preventScroll: true });
      }
    });
    render();
    dailyReturns.restoreComparison(saved?.dailyComparison);
    const resizeObserver = new ResizeObserver(() => {
      const width = Math.round(plot.getBoundingClientRect().width);
      if (width > 0 && width !== drawnWidth) scheduleRender();
    });
    resizeObserver.observe(plot);
    card.captureState = () => ({ windowDays: sharedWindowDays, windowBars: sharedWindowBars ?? sharedWindowDays * barsPerWindowUnit(period), anchorStart: dates[windowStart], dailyComparison: dailyReturns.getComparison(),
      analysis: card.querySelector('.analysis-tab[aria-selected="true"]').dataset.analysis });
    card.pause = () => { industryPaused = true; industryBreadth.stop(); hideChartCursor(); dailyReturns.pause(); };
    card.syncVisibility = () => { industryPaused = false; mountInformation(); zoomWindow(sharedWindowDays, 1, false); dailyReturns.resume(); scheduleRender(); };
    card.syncPriceScale = scheduleRender;
    card.syncReferenceMarkers = () => { syncReferenceControls(); scheduleRender(); };
    card.syncStatisticsStatus = syncStatisticsStatus;
    card.setTradingResult = (value, display) => { if (value !== tradingResult) { tip.scrollTop = 0; cursorTradeIds = []; } tradingResult = value; if (display) tradingDisplay = { ...display }; scheduleRender(); };
    card.focusBar = index => {
      const bar = bars[index]; if (!bar) return;
      selected.add(bar.time); render(); pinCursor(bar);
    };
    card.focusTime = at => {
      if (!at) return false;
      let index = bars.findIndex(bar => bar.date + " " + bar.time === at);
      if (index < 0 && period === "cycle") index = bars.findIndex(bar => bar.cycle?.start <= at && at <= bar.cycle?.end);
      if (index < 0 && ["week", "month"].includes(period)) {
        const bucket = date => {
          if (period === "month") return date.slice(0, 7);
          const day = new Date(date + "T00:00:00Z"); day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
          return day.toISOString().slice(0, 10);
        };
        index = bars.findIndex(bar => bucket(bar.date) === bucket(at.slice(0, 10)));
        if (index >= 0) chartSettingsRoot.querySelector(".indicator-status").textContent = `统计截止 ${at}；已定位相应${PERIODS[period]}，图表显示本地该周期完整行情。`;
      }
      if (index >= 0) card.focusBar(index);
      else chartSettingsRoot.querySelector(".indicator-status").textContent = `该股票在 ${at} 没有已加载K线，当前显示已有行情。`;
      return index >= 0;
    };
    card.dispose = () => { industryBreadth.stop(); information.remove(); dailyReturns.dispose(); resizeObserver.disconnect(); document.removeEventListener("fullscreenchange", onFullscreenChange); if (renderFrame !== null) cancelAnimationFrame(renderFrame); };
    return card;
  }

  async function initialize() {
    if (loading) return;
    loading = true;
    ++selectionVersion;
    app.setAttribute("aria-busy", "true");
    stockList.setAttribute("aria-busy", "true");
    search.disabled = true;
    loadStatus.textContent = "正在读取通达信股票目录";
    app.innerHTML = '<section class="state-panel" role="status"><span class="spinner" aria-hidden="true"></span><h2>正在加载沪深北股票列表</h2><p>选择股票后异步加载行情，默认前复权。</p></section>';
    mountLayoutControls();
    stockList.innerHTML = '<p class="nav-message">正在加载股票列表…</p>';
    try {
      const catalog = await requestData("/api/stocks");
      if (!Array.isArray(catalog.stocks) || !catalog.stocks.every(s => /^\d{6}$/.test(s.key) && typeof s.name === "string" && typeof s.code === "string" && ["sh", "sz", "bj"].includes(s.exchange))) throw new Error("股票目录格式无效。");
      stocks = catalog.stocks;
      if (isIndexCategory(category) || isIndexKey(activeKey) || isIndexKey(comparisonStockKey) || [...comparisonAddedStocks].some(isIndexKey)) await loadIndustryIndices();
      const validCodes = new Set([...stocks, ...industryIndices, ...conceptIndices].map(stock => stock.key));
      for (const key of comparisonAddedStocks) if (!validCodes.has(key) && (!isIndexKey(key) || industryIndicesState === "ready")) comparisonAddedStocks.delete(key);
      if (!stocks.length) throw new Error("通达信目录暂无 A 股，请更新通达信股票列表。");
      for (const view of views.values()) view.dispose?.();
      views.clear();
      search.disabled = false;
      loadGroups();
      stockMarketCounts = catalog.meta?.counts || {};
      const initial = instrumentForKey(activeKey) ? activeKey : stocks.some(s => s.key === "002407") ? "002407" : stocks[0].key;
      page = Math.max(0, Math.floor(filteredStocks().findIndex(s => s.key === initial) / PAGE_SIZE));
      if (activeView === "trading") showView("trading", { runAll: true });
      await selectStock(initial, false, false);
      showView(activeView);
      stockList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    } catch (error) {
      stocks = [];
      document.getElementById("stock-count").textContent = "—";
      document.getElementById("search-empty").hidden = true;
      stockList.innerHTML = '<p class="nav-message">股票列表未加载</p>';
      loadStatus.textContent = "加载失败";
      app.innerHTML = `<section class="state-panel" role="alert"><h2>行情服务尚未就绪</h2><p>${escapeHTML(error.message)}</p><button class="btn retry" type="button">重新加载</button></section>`;
      app.querySelector(".retry").addEventListener("click", initialize);
    } finally {
      loading = false;
      app.setAttribute("aria-busy", "false");
      stockList.setAttribute("aria-busy", "false");
      if (stocks.length) { preferencesReady = true; savePagePreferences(); }
    }
  }

  document.getElementById("nav-prev").addEventListener("click", () => { page--; renderNavigation(); stockList.scrollTop = 0; });
  document.getElementById("nav-next").addEventListener("click", () => { page++; renderNavigation(); stockList.scrollTop = 0; });
  for (const button of document.querySelectorAll("[data-market]")) {
    button.addEventListener("click", () => {
      market = button.dataset.market;
      for (const tab of document.querySelectorAll("[data-market]")) tab.setAttribute("aria-pressed", String(tab === button));
      filterNavigation();
    });
  }
  for (const button of document.querySelectorAll("[data-category]")) {
    button.addEventListener("click", () => {
      category = button.dataset.category;
      if (isIndexCategory(category) && industryIndicesState === "idle") loadIndustryIndices();
      groupSearch.value = "";
      for (const tab of document.querySelectorAll("[data-category]")) tab.setAttribute("aria-pressed", String(tab === button));
      renderGroupControls();
      filterNavigation();
    });
  }
  groupSearch.addEventListener("input", renderGroupControls);
  groupSelect.addEventListener("change", () => {
    groupSelections.set(category, groupSelect.value); renderGroupControls(); filterNavigation();
  });
  document.getElementById("comparison-added-clear").addEventListener("click", () => { comparisonAddedStocks.clear(); filterNavigation(); queuePreferenceSave(); });
  document.getElementById("reload-groups").addEventListener("click", loadGroups);
  document.getElementById("reload-industry-indices").addEventListener("click", loadIndustryIndices);
  document.getElementById("favorite-current").addEventListener("click", () => toggleFavorite(activeKey));
  document.getElementById("import-watchlist").addEventListener("click", () => {
    for (const key of tdxWatchlist) favorites.add(key);
    saveFavorites();
    filterNavigation();
  });
  document.getElementById("clear-list-filters").addEventListener("click", () => {
    category = "all";
    market = "all";
    search.value = groupSearch.value = "";
    groupSelections.clear();
    for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === "all"));
    for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === "all"));
    renderGroupControls();
    filterNavigation();
  });
  adjustmentSelect.addEventListener("change", () => {
    const fromPointer = pointerSelect === adjustmentSelect, origin = document.activeElement;
    pointerSelect = null;
    adjustment = adjustmentSelect.value;
    indicatorStatistics?.settingsChanged();
    chartStatisticsMarkers?.contextChanged();
    renderNavigation();
    if (activeKey) {
      const selected = activeKey, mode = adjustment;
      Promise.resolve(selectStock(activeKey, false, isChartView())).then(() => { if (fromPointer && selected === activeKey && mode === adjustment) focusChart(origin); });
    }
  });
  document.getElementById("refresh-stock").addEventListener("click", () => { if (activeView === "comparison") stockComparison.refresh(); else if (activeKey) selectStock(activeKey, true); });
  document.getElementById("show-shortcuts").addEventListener("click", () => shortcutHelp.showModal());
  document.getElementById("stats-shortcuts").addEventListener("click", () => shortcutHelp.showModal());
  for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => showView(button.dataset.view, { runAll: button.dataset.view === "trading" }));
  function selectStatisticsTab(next) {
    statisticsTab = next;
    try { localStorage.setItem("kline30.statistics-tab.v1", next); } catch { }
    showView("statistics");
  }
  for (const button of document.querySelectorAll("[data-statistics-tab]")) button.addEventListener("click", () => selectStatisticsTab(button.dataset.statisticsTab));
  document.querySelector(".statistics-tabs").addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault(); selectStatisticsTab(event.key === "Home" ? "slots" : event.key === "End" ? "indicators" : statisticsTab === "slots" ? "indicators" : "slots");
    document.querySelector(`[data-statistics-tab="${statisticsTab}"]`).focus();
  });
  document.getElementById("close-shortcuts").addEventListener("click", () => shortcutHelp.close());
  document.addEventListener("keydown", event => {
    if (activeView === "trading" && !event.defaultPrevented && shortcutsEnabled.checked && (event.ctrlKey !== event.metaKey) && !event.altKey && !event.shiftKey
      && event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !document.querySelector("dialog[open]") && (!mobileSidebar || mobileSidebar === "right")) {
      event.preventDefault(); if (!event.repeat) tradingSystem?.run(); return;
    }
    const combinationKey = event.key === "Process" ? event.code : event.key;
    const cursorCombination = (event.ctrlKey !== event.metaKey) && !event.altKey
      && (["ArrowLeft", "ArrowRight"].includes(combinationKey) || (!event.shiftKey && ["Home", "End"].includes(combinationKey)));
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
      const target = event.target;
      if (event.defaultPrevented || !shortcutsEnabled.checked || !isChartView() || !activeKey || event.isComposing || event.keyCode === 229
        || app.getAttribute("aria-busy") === "true" || document.querySelector("dialog[open]")
        || target instanceof Element && target.closest("input, textarea, select, [contenteditable], [role='textbox'], [role='combobox']")) return;
      event.preventDefault(); if (!event.repeat) toggleSubPane(Number(event.key)); return;
    }
    if (event.defaultPrevented || event.altKey || ((event.ctrlKey || event.metaKey) && !cursorCombination)) return;
    const target = event.target;
    const control = target instanceof Element ? target.closest("input, textarea, select, [role='textbox'], [role='combobox']") : null;
    const editable = (control && !control.matches("input[type='checkbox'], input[type='radio'], input[type='range'], input[type='button'], input[type='submit'], input[type='reset'], input[type='color'], input[type='file']"))
      || (target instanceof Element && (target.isContentEditable || (target.closest("[contenteditable]") && target.closest("[contenteditable]").getAttribute("contenteditable") !== "false")));
    const composing = event.isComposing || event.keyCode === 229 || event.key === "Process";
    const physicalKey = /^Key[A-Z]$/.test(event.code) ? event.code.slice(-1).toLowerCase()
      : /^Digit[0-9]$/.test(event.code) ? event.code.slice(-1)
      : /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|Escape)$/.test(event.code) ? event.code
      : event.code === "BracketLeft" ? "[" : event.code === "BracketRight" ? "]" : event.code === "Slash" && !event.shiftKey ? "/" : null;
    // Windows IME can emit Process/229 outside editors; use the physical chart key.
    if (composing && (editable || !physicalKey)) return;
    const rawKey = !editable && physicalKey && (composing || /^Key[A-Z]$/.test(event.code)) ? physicalKey : event.key;
    const key = event.shiftKey && /^Digit[1-8]$/.test(event.code) ? event.code.slice(-1)
      : event.shiftKey && "!@#$%^&*".includes(event.key) && event.key.length === 1 ? String("!@#$%^&*".indexOf(event.key) + 1)
      : rawKey.length === 1 ? rawKey.toLowerCase() : rawKey;
    if (document.querySelector("dialog[open]") && !shortcutHelp.open) return;
    if (!shortcutHelp.open && shortcutsEnabled.checked && (isChartView() || activeView === "comparison") && key === "/" && !event.shiftKey && !search.disabled && (!editable || target === search)) {
      event.preventDefault();
      if (!event.repeat) {
        const visible = narrowLayout ? mobileSidebar === "left" : sidebarVisibility.left;
        toggleSidebar("left", !visible);
        if (visible) {
          if (!focusChart()) document.getElementById("toggle-left-sidebar").focus({ preventScroll: true });
        } else { search.focus(); search.select(); }
      }
      return;
    }
    if (!shortcutHelp.open && shortcutsEnabled.checked && !editable && !event.shiftKey && ["l", "s"].includes(key)) {
      event.preventDefault();
      if (!event.repeat) toggleSidebar(key === "l" ? "left" : "right");
      return;
    }
    if (mobileSidebar && !shortcutHelp.open) {
      if (key === "Escape") { event.preventDefault(); closeMobileSidebar(); }
      if (event.key === "Tab") {
        const panel = document.getElementById(mobileSidebar === "left" ? "stock-navigation" : "chart-tools");
        const focusable = [...panel.querySelectorAll('button, input, select, summary, [tabindex="0"]')].filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
        if (focusable.length) {
          const next = event.shiftKey ? focusable.at(-1) : focusable[0], boundary = event.shiftKey ? focusable[0] : focusable.at(-1);
          if (document.activeElement === boundary || !panel.contains(document.activeElement)) { event.preventDefault(); next.focus(); }
        }
      }
      if (target !== search || mobileSidebar !== "left" || !["Enter", "ArrowUp", "ArrowDown"].includes(key)) return;
    }
    if (!shortcutHelp.open && target === search && key === "Enter" && !event.shiftKey) {
      const matches = filteredStocks();
      const current = matches.findIndex(stock => stock.key === (activeView === "comparison" ? comparisonStockKey : activeKey));
      const index = Math.max(0, current), stock = matches[index];
      if (stock) {
        event.preventDefault();
        if (!event.repeat) {
          search.value = "";
          filterNavigation();
          search.blur();
          closeStockNavigation();
          if (current >= 0 && isChartView()) {
            focusChart();
          } else {
            const origin = document.activeElement;
            // Keep the restored filter list on its first page.
            Promise.resolve(selectFromKeyboard(stock, 0)).then(() => focusChart(origin));
          }
        }
      }
      return;
    }
    if (shortcutHelp.open || !shortcutsEnabled.checked) return;
    // Preserve typing, IME confirmation, native select navigation and range controls.
    if (target instanceof Element && target.closest("[role='tablist']") && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return;
    if (target === search && !event.shiftKey) {
      if (["ArrowUp", "ArrowDown"].includes(key)) {
        event.preventDefault();
        if (!event.repeat) stepStock(key === "ArrowUp" ? -1 : 1, { keepNavigationOpen: true });
      } else if (event.key === "Escape") {
        event.preventDefault();
        search.value = "";
        filterNavigation();
        search.blur();
        closeStockNavigation();
        app.querySelector(".chart-scroll")?.focus({ preventScroll: true });
      }
      return;
    }
    if (activeView === "statistics" && event.key === "Escape" && !event.shiftKey && marketStatistics.exitEditor(target)) {
      event.preventDefault();
      return;
    }
    const navigationGroup = target instanceof Element && target.closest("[role='tablist'], .indicator-options, .candle-color-buttons, .opening-trend-color-buttons, .candle-style-buttons, .chart-period-options, .chart-main-shortcuts, .sub-chart-toolbar");
    if (isChartView() && key === "Escape" && !event.shiftKey && (control || navigationGroup) && focusChart()) {
      event.preventDefault(); app.querySelector(".stock-view")?.handleShortcut?.("Escape"); return;
    }
    const nativeNavigation = control?.matches("input[type='range'], input[type='radio']") && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(key);
    if (editable || nativeNavigation) return;
    if (cursorCombination) {
      if (isChartView() && app.getAttribute("aria-busy") !== "true" && app.querySelector(".stock-view")?.handleShortcut?.(key, false,
          { cursorCount: event.shiftKey ? 50 : 10, historyEdge: key === "Home" || key === "End" })) event.preventDefault();
      return;
    }
    if (event.shiftKey && !["?", "+"].includes(key) && !(isChartView() && ["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "m", "i", "c", "b", "p", ..."12345678"].includes(key))) return;
    if (event.repeat && (["/", "?", "F1", "r", "a", "h", "v", "f", "m", "i", "c", "d", "t", "e", "b", "p", ..."12345678"].includes(key) ||
        (activeView === "trading" && ["j", "k"].includes(key)) ||
        (!event.shiftKey && ["PageUp", "PageDown"].includes(key)) ||
        (activeView === "statistics" && ["b", "c", "x", "g", "[", "]"].includes(key)))) {
      event.preventDefault();
      return;
    }
    if (key === "?" || key === "F1") {
      event.preventDefault();
      shortcutHelp.showModal();
    } else if (key === "v") {
      event.preventDefault(); showView(activeView === "chart" ? "statistics" : "chart");
    } else if (activeView === "statistics") {
      if ((statisticsTab === "indicators" ? indicatorStatistics : marketStatistics).shortcut(key)) event.preventDefault();
    } else if (activeView === "comparison") {
      if (key === "r") { event.preventDefault(); stockComparison.refresh(); }
      else if (["PageUp", "PageDown"].includes(key)) { event.preventDefault(); stepStock(key === "PageUp" ? -1 : 1); }
      else if (/^[1-8]$/.test(key) && activeKey) { event.preventDefault(); changeTimeframe(Object.keys(PERIODS)[Number(key) - 1]); }
    } else if (!event.shiftKey && (key === "PageUp" || key === "PageDown") && stocks.length) {
      event.preventDefault();
      stepStock(key === "PageUp" ? -1 : 1);
    } else if (!event.shiftKey && /^[1-8]$/.test(key) && activeKey) {
      event.preventDefault(); changeTimeframe(Object.keys(PERIODS)[Number(key) - 1]);
    } else if (app.getAttribute("aria-busy") !== "true") {
      if (key === "r" && activeKey) {
        event.preventDefault();
        selectStock(activeKey, true);
      } else if (activeView === "trading" && ["j", "k"].includes(key)) {
        if (tradingSystem?.stepChartStrategy(key === "j" ? -1 : 1)) event.preventDefault();
      } else if (["m", "i", "c"].includes(key) && activeKey) {
        event.preventDefault(); cycleChartSetting(key, event.shiftKey ? -1 : 1);
      } else if (key === "e" && activeKey) {
        event.preventDefault(); openParameters();
      } else if (key === "b" && activeKey) {
        event.preventDefault(); setSubIndicator(event.shiftKey ? "volume" : "rangeReturn"); focusChart();
      } else if (key === "d" && activeKey) {
        event.preventDefault(); chartSettingsRoot.querySelector(".record-enabled").click();
      } else if (key === "f" && activeKey) {
        event.preventDefault(); document.getElementById("favorite-current").click();
      } else if (app.querySelector(".stock-view")?.handleShortcut?.(key, event.shiftKey)) {
        event.preventDefault();
      }
    }
  });
  search.addEventListener("input", filterNavigation);
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY));
    if (Array.isArray(saved) && saved.every(key => typeof key === "string" && /^\d{6}$/.test(key))) {
      favorites = new Set(saved);
      favoritesInitialized = true;
    }
  } catch { /* Import TDX defaults when browser storage is empty or unavailable. */ }
  const comparisonRequests = window.KlineRequests.createClient({ base: API_BASE, timeout: 180000, concurrency: 3 });
  stockComparison = window.createStockComparison({ root: document.getElementById("stock-comparison"),
    request: comparisonRequests.request, initialKey: comparisonStockKey,
    getScope: comparisonScope,
    getContext: () => app.getAttribute("aria-busy") === "true" ? null : app.querySelector(".stock-view")?.getComparisonContext?.(),
    getChartWindow: () => app.querySelector(".stock-view")?.getDateWindow?.(),
    getControls: () => ({ ...app.querySelector(".stock-view")?.getComparisonControls?.(), periods: BASE_PERIODS, period: selectedBasePeriod(), periodLabel: chartPeriodLabel(),
      filtering: comparisonFilter?.pending() || false,
      loading: app.getAttribute("aria-busy") === "true", adjust: adjustment,
      markerVisibility: { ...chartMarkers?.getSettings().visibility, statistics: chartStatisticsMarkers?.getSettings().enabled,
        stockEvents: stockEventMarkers?.getSettings().enabled ?? true } }),
    sortRoot: document.getElementById("comparison-sort"),
    onRankingChange: () => { if (activeView !== "comparison") return; renderNavigation(); document.querySelector(".list-caption > span:last-child").textContent = stockComparison.getSortLabel(); },
    onMarkerToggle: group => { if (group === "stockEvents") stockEventMarkers.toggle(); else if (group === "statistics") chartStatisticsMarkers.setEnabled(!chartStatisticsMarkers.getSettings().enabled); else chartMarkers.setVisibility({ [group]: !chartMarkers.getSettings().visibility[group] }); },
    onPeriodChange: changeTimeframe,
    onPresetChange: count => app.querySelector(".stock-view")?.setComparisonPreset?.(count),
    onRefreshReference: async () => {
      const key = app.querySelector(".stock-view")?.stockData.key || activeKey;
      const version = selectionVersion + 1;
      const loaded = await selectStock(key, true, false, true, { keepNavigationOpen: true });
      if (loaded === true) comparisonFilter?.refresh();
      return loaded === true && version === selectionVersion && activeView === "comparison";
    },
    informationRoot: document.getElementById("chart-information"),
    getStockInformation: async (key, context, { signal, refresh }) => {
      const cached = views.get(stockCacheKey(key, context.adjust, context.period, { cycleBasePeriod: context.cycleContext?.basePeriod, cycleBasis: context.cycleContext?.basis }))?.stockData;
      if (cached && !refresh && (context.period !== "cycle" || JSON.stringify(cached.cycleContext) === JSON.stringify(context.cycleContext))) return cached;
      const payload = await comparisonRequests.request(`${instrumentPath(key)}?year=${YEAR}&adjust=${isIndexKey(key) ? "none" : context.adjust}&period=${context.period}${cycleQuery(context.period, context.cycleContext)}${context.period === "day" ? "&historyDays=" + MAX_DAILY_HISTORY : ""}${refresh ? "&refresh=1" : ""}`, { signal });
      return normalizeData({ [key]: payload })[0];
    },
    onChartWindowChange: (start, count) => app.querySelector(".stock-view")?.setDateWindow?.(start, count),
    getMarkers: comparisonMarkers, getMarkerShape: comparisonMarkerShape,
    getFilterRange: () => comparisonFilter?.range() || null,
    onOpenMarkers: () => { selectToolTab("references"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); },
    onOpenInformation: () => { selectToolTab("information"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); },
    onOpenNavigation: async () => {
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { return; } }
      if (narrowLayout) openMobileSidebar("left"); else if (!sidebarVisibility.left) toggleSidebar("left");
      search.focus(); search.select();
    },
    onHighlight: key => { comparisonStockKey = key; renderNavigation(); queuePreferenceSave(); stockEventMarkers?.contextChanged(); },
    onInformationChange: () => stockEventMarkers?.updateView(),
    onEventMarker: marker => stockEventMarkers?.open(marker.events[0].id),
    onAdjustWindow: () => showView("chart") });
  document.querySelector("[data-comparison-add]").addEventListener("click", openComparisonPicker);
  comparisonFilter = window.ComparisonFilter.create({ dialog: document.getElementById("comparison-filter-dialog"), chartRoot: document.getElementById("stock-comparison"),
    request: comparisonRequests.request, getCandidates: comparisonCandidates,
    getContext: () => ({ reference: activeKey, cycleContext: cycleDescriptor(), period: timeframe, periodLabel: chartPeriodLabel(), adjust: adjustment, today: TODAY }),
    getWindow: () => app.querySelector(".stock-view")?.getDateWindow?.(), initial: savedComparisonFilter,
    onChange: () => {
      if (activeView === "comparison") { stockComparison.setFiltering(comparisonFilter.pending()); stockComparison.markersChanged(); renderNavigation(); }
      queuePreferenceSave();
    }, onSelect: key => stockComparison.highlight(key) });
  comparisonFilter.activate(activeView === "comparison");
  marketStatistics = window.createMarketStatistics({
    root: document.getElementById("market-statistics"), request: requestData,
    getScope: currentListScope,
    openStock: key => selectStock(key), escapeHTML, year: YEAR, today: TODAY
  });
  indicatorStatistics = window.createIndicatorStatistics({ root: document.getElementById("indicator-statistics"), request: requestData,
    getScope: currentListScope,
    getStockCount: () => stocks.length, getSettings: () => chartSettings, getAdjustment: () => adjustment,
    getCycleContext: () => cycleDescriptor() || { reference: activeKey, basePeriod: timeframe === "cycle" ? cycleBasePeriod : timeframe, basis: cycleBasis, adjust: adjustment },
    setAdjustment: value => { adjustmentSelect.value = value; adjustmentSelect.dispatchEvent(new Event("change")); }, applySettings: applyChartSettings,
    setMarkerStyle: value => setMarkerStyle(value, "indicator"),
    openStock: async (key, options) => {
      setTimeframe(options.period);
      const events = { ...chartSettings.events, enabled: true, metric: options.metric, lookbacks: options.lookbacks };
      applyChartSettings({ ...chartSettings, events });
      renderChartSettings(false);
      await selectStock(key);
      app.querySelector(".stock-view")?.focusTime?.(options.at);
    }, escapeHTML });
  chartMarkers = window.createChartMarkers({ root: document.getElementById("chart-reference-markers"), request: requestData, year: YEAR, esc: escapeHTML,
    getMarkerStyle: kind => kind ? indicators.markerStyleFor(chartSettings, kind) : indicators.sharedMarkerStyle(chartSettings), onMarkerStyle: setMarkerStyle,
    onChange(markers) { referenceMarkers = new Map(markers.map(marker => [marker.date, marker])); app.querySelector(".stock-view")?.syncReferenceMarkers?.(); tradingSystem?.syncReferenceMarkers(); stockComparison?.markersChanged(); } });
  const statisticsMarkerRoot = document.createElement("section"); statisticsMarkerRoot.className = "chart-statistics-marker-settings";
  document.getElementById("chart-reference-markers").append(statisticsMarkerRoot);
  chartStatisticsMarkers = window.createChartStatisticsMarkers({ root: statisticsMarkerRoot, request: requestData,
    getScope: currentListScope,
    getContext: () => ({ period: timeframe, adjustment, settings: chartSettings, cycleContext: cycleDescriptor() }),
    onChange: () => { app.querySelector(".stock-view")?.syncReferenceMarkers?.(); stockComparison?.markersChanged(); },
    onStatus: () => app.querySelector(".stock-view")?.syncStatisticsStatus?.(), onMarkerStyle: setMarkerStyle, escapeHTML });
  const stockEventRoot = document.createElement("section");
  document.getElementById("chart-reference-markers").prepend(stockEventRoot);
  stockEventMarkers = window.createStockEventMarkers({ root: stockEventRoot,
    request: window.KlineRequests.createClient({ base: API_BASE, timeout: 45000, concurrency: 2 }).request,
    getContext: () => {
      const view = app.querySelector(".stock-view"), range = view?.getDateWindow?.();
      if (app.getAttribute("aria-busy") === "true" || !range?.start || activeView === "statistics") return null;
      const key = activeView === "comparison" ? stockComparison.getHighlighted() : view.stockData.key;
      const stock = stocks.find(row => row.key === key); if (!stock) return null;
      return { key, name: stock.name, start: range.labelStart || range.start, end: range.end, period: timeframe, view: activeView };
    },
    getBars: key => activeView === "comparison" ? stockComparison.getEventBars(key)
      : app.querySelector(".stock-view")?.stockData.key === key ? app.querySelector(".stock-view").stockData.bars : [],
    getStyle: () => indicators.markerStyleFor(chartSettings, "stockEvent"), onStyle: value => setMarkerStyle(value, "stockEvent"),
    onChange: () => { app.querySelector(".stock-view")?.syncReferenceMarkers?.(); stockComparison?.markersChanged(); },
    onOpen: () => { selectToolTab("references"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); },
    onLocate: at => { if (activeView === "comparison") stockComparison.focusTime(at); else app.querySelector(".stock-view")?.focusTime?.(at); } });
  const chartSettingsRoot = document.getElementById("chart-indicators");
  const mainLabels = { none: "纯K线", sma: "MA", ema: "EMA", wma: "WMA", gmma: "顾比均线", regression: "线性回归", boll: "布林带",
    bbi: "BBI", hma: "HMA", dema: "DEMA", tema: "TEMA", donchian: "唐奇安通道", chipCost: "筹码成本", vwma: "VWMA" };
  const subLabels = { volume: "成交量", amount: "成交额", macd: "MACD", kdj: "KDJ", rsi: "RSI", rangeReturn: "区间涨幅", changeAmplitude: "涨跌幅及振幅", cci: "CCI", wr: "W&R", obv: "OBV", atr: "ATR", bias: "BIAS",
    dmi: "DMI", roc: "ROC", mtm: "MTM", trix: "TRIX", mfi: "MFI", cmf: "CMF", psy: "PSY", industryChange: "行业涨跌占比", industryAmplitude: "行业振幅占比" };
  const indicatorOptions = (groups, names) => groups.map(([label, keys]) => `<optgroup label="${label}">${keys.map(key => `<option value="${key}">${escapeHTML(names[key])}</option>`).join("")}</optgroup>`).join("");
  const mainOptions = indicatorOptions([["均线", ["sma", "ema", "wma", "hma", "dema", "tema"]], ["综合趋势", ["gmma", "bbi", "regression"]], ["价格通道", ["boll", "donchian"]], ["筹码与成本", ["chipCost", "vwma"]]], indicators.overlayNames);
  const subOptions = indicatorOptions([["价格动量", ["rangeReturn", "changeAmplitude", "macd", "kdj", "rsi", "cci", "wr", "bias", "roc", "mtm", "trix", "psy"]], ["行业占比", ["industryChange", "industryAmplitude"]], ["趋势与波动", ["dmi", "atr"]], ["成交量与资金", ["volume", "amount", "obv", "mfi", "cmf"]]], indicators.subNames);
  const colorLabels = indicators.colorLabelsForPeriod(timeframe);
  chartSettingsRoot.innerHTML = `<section class="panel indicator-preset-section"><div class="section-heading"><h3>指标设置</h3><button class="text-button indicator-reset" type="button" title="恢复默认指标、周期、K线配色和日背景">恢复默认</button></div><div class="chart-settings-body">
    <details class="indicator-price-settings"><summary>价格来源 · 全局默认与单项覆盖</summary><div class="chart-price-source-editor"></div></details>
    <fieldset><legend>主图指标</legend><div class="indicator-options indicator-strip" role="group" aria-label="主图指标">${Object.keys(mainLabels).map(key =>
      `<button class="btn main-indicator-button" type="button" data-main-mode="${key}" aria-pressed="false" title="${escapeHTML(indicators.overlayNames[key] || "纯K线（无叠加）")}">${mainLabels[key]}</button>`).join("")}</div>
      <details class="indicator-more"><summary>主图指标说明</summary><label class="indicator-picker" hidden>全部主图指标<select class="main-indicator-select" aria-label="全部主图指标" aria-describedby="main-indicator-description" aria-keyshortcuts="M Shift+M"><option value="none">纯K线（无叠加）</option>${mainOptions}<option value="custom" disabled>多指标叠加</option></select></label>
      <p class="main-indicator-description section-note" id="main-indicator-description" aria-live="polite"></p></details><p class="main-indicator-custom section-note" aria-live="polite" hidden></p></fieldset>
    <fieldset><legend class="sub-pane-editing">正在编辑副图 1</legend><label class="indicator-picker">编辑编号<select class="active-sub-pane" aria-label="正在编辑副图编号">${Array.from({ length: 9 }, (_, index) => `<option value="${index + 1}">副图 ${index + 1}</option>`).join("")}</select></label><div class="sub-pane-switches" role="group" aria-label="副图显隐（Alt+1～9）"></div><div class="indicator-options indicator-strip" role="group" aria-label="副图指标">${Object.entries(subLabels).map(([key, label]) =>
      `<button class="btn sub-indicator-button" type="button" data-sub-mode="${key}" aria-pressed="false" title="${escapeHTML(indicators.subNames[key])}">${label}</button>`).join("")}</div>
      <details class="indicator-more"><summary>副图指标说明</summary><label class="indicator-picker" hidden>全部副图指标<select class="sub-indicator-select" aria-label="全部副图指标" aria-describedby="sub-indicator-description" aria-keyshortcuts="I Shift+I">${subOptions}</select></label>
      <p class="sub-indicator-description section-note" id="sub-indicator-description" aria-live="polite"></p></details>
      <div class="change-amplitude-filter" role="group" aria-label="涨跌幅及振幅阈值过滤" hidden>
        <div class="change-amplitude-inputs"><label>绝对涨跌幅阈值（%）<input type="number" min="0" step="any" required data-change-amplitude-threshold="change" aria-label="绝对涨跌幅阈值百分比"></label>
        <label>振幅阈值（%）<input type="number" min="0" step="any" required data-change-amplitude-threshold="amplitude" aria-label="振幅阈值百分比"></label></div>
        <div class="change-amplitude-inputs"><label>Top筛选方向<select class="change-amplitude-top-mode" aria-label="Top涨跌筛选方向"><option value="off">关闭Top筛选</option><option value="up">仅上涨</option><option value="down">仅下跌</option><option value="both">上涨和下跌</option></select></label>
        <label>Top X（%）<input class="change-amplitude-top-percent" type="number" min="0" max="100" step="any" required aria-label="Top涨跌百分比" aria-describedby="change-amplitude-top-note"></label></div>
        <p class="section-note">按当前K线周期计算，两项独立过滤；≥阈值显示，0表示不过滤。</p>
        <p class="section-note" id="change-amplitude-top-note">Top按当前窗口及已显示时段分别取涨跌前X%，0＜X≤100；边界并列全部保留，再叠加涨跌阈值。振幅独立过滤。</p>
        <button type="button" class="btn change-amplitude-clear">清除过滤</button><p class="change-amplitude-status section-note" role="status" aria-live="polite"></p>
      </div>
      <div class="range-return-filter" role="group" aria-label="区间涨跌幅Top过滤" hidden>
        <div class="change-amplitude-inputs"><label>Top筛选方向<select class="range-return-top-mode" aria-label="区间Top涨跌筛选方向"><option value="off">关闭Top筛选</option><option value="up">仅上涨</option><option value="down">仅下跌</option><option value="both">上涨和下跌</option></select></label>
        <label>Top X（%）<input class="range-return-top-percent" type="number" min="0" max="100" step="any" required aria-label="区间Top涨跌百分比" aria-describedby="range-return-top-note"></label></div>
        <p class="section-note" id="range-return-top-note">各区间与当日涨跌分别独立排名，按当前窗口及已显示时段取涨跌前X%，0＜X≤100；数量向上取整，边界并列全部保留。</p>
        <button type="button" class="btn range-return-clear">清除过滤</button><p class="range-return-status section-note" role="status" aria-live="polite"></p>
      </div>
      <div class="sub-display-options"><label><input type="checkbox" class="sub-reference-enabled">参考线</label><label><input type="checkbox" class="sub-state-enabled">状态提示</label></div></fieldset>
    <button class="text-button parameter-edit" type="button" title="编辑当前周期的指标参数（E）" aria-keyshortcuts="E">设置指标参数</button>
    <details class="event-marker-settings"><summary>事件标记</summary><label><input class="indicator-event-enabled" type="checkbox">显示指标事件</label>
      <label class="indicator-picker">统一设置全部样式<select class="event-marker-style" aria-label="全部事件标记样式">${indicators.markerStyleOptions(true)}</select></label>
      <div class="marker-style-settings">${Object.entries(indicators.markerKinds).map(([kind, label]) => `<label class="indicator-picker">${label}<select class="marker-class-style" data-marker-kind="${kind}" aria-label="${label}标记样式">${indicators.markerStyleOptions()}</select></label>`).join("")}</div>
      <label class="indicator-picker">指标<select class="indicator-event-metric" aria-label="事件标记指标"></select></label>
      <fieldset><legend>事件类型</legend>${Object.entries(indicators.eventTypes).map(([key, label]) => `<label><input type="checkbox" class="indicator-event-type" data-event-type="${key}">${label}</label>`).join("")}</fieldset>
      <fieldset><legend>突破比较窗口（当前周期K线）</legend>${Object.keys(indicators.recordOpacities).map(n => `<label><input type="checkbox" class="indicator-event-lookback" value="${n}">${n}根</label>`).join("")}</fieldset>
      <p class="section-note">十类样式可单独设置，也可统一修改。统计新高新低、多头空头、涨跌幅与振幅分别设置样式，四组位置与配色固定，零差仍显示顶部2px灰线。指标事件采用统计页规则与已应用参数，缩放不改变计算。</p>
    </details>
    <details class="cost-settings"><summary>筹码与成本 · 本地估算</summary>
      <label><input class="cost-overlay-toggle" type="checkbox" data-overlay="chipCost">筹码成本线</label>
      <label class="indicator-picker">筹码来源<select class="chip-source" aria-label="筹码来源"><option value="local">本地估算（无需筹码接口）</option><option value="tushare">Tushare每日筹码（需权限）</option></select></label>
      <label class="indicator-picker chip-lookback-label">估算窗口（交易日）<select class="chip-lookback" aria-label="本地筹码估算窗口">${[20, 60, 120, 240].map(days => `<option value="${days}">${days}日</option>`).join("")}</select></label>
      <div class="chip-line-options" role="group" aria-label="筹码线显示">${Object.entries(indicators.chipLines).map(([key, label]) =>
        `<label><input class="chip-line-toggle" type="checkbox" data-chip-line="${key}">${label}</label>`).join("")}</div>
      <p class="chip-cost-status section-note" role="status"></p><button class="btn chip-cost-retry" type="button">刷新筹码</button>
      <label><input class="cost-overlay-toggle" type="checkbox" data-overlay="vwma">成交量加权均线 VWMA</label>
      <button class="text-button vwma-edit" type="button">设置VWMA周期</button>
      <p class="section-note cost-timeframe-note"></p>
      <details class="section-note"><summary>筹码与成本口径</summary><p>默认使用通达信本地日线估算：将窗口内每天典型价（高＋低＋收）÷3按实际成交量加权，取5%、50%、95%分位和均价。它表示成交价格分布，不代表实际持仓或Tushare筹码；不假设换手率。窗口须完整，历史不足或总成交量为零时留空。分钟图使用前一交易日，日/周/月线取本根最后交易日；对应日期缺失时留空。不复权估算无需Tushare；复权估算仍须价格复权因子，缺失时明确报错。Tushare来源须有cyq_perf权限。VWMA独立按当前K线根数计算。</p></details>
    </details>
    <details class="indicator-advanced"><summary>多指标叠加与周期设置</summary><div class="indicator-advanced-body"><fieldset><legend>主图叠加（可多选）</legend>${Object.entries(indicators.overlayNames).map(([key, label]) =>
      `<label><input type="checkbox" class="chart-overlay" data-overlay="${key}">${label}</label>`).join("")}</fieldset>
    <div class="indicator-parameter-editor"><h4>主图参数</h4><div class="main-parameter-editor"></div><h4 class="sub-parameter-heading">正在编辑副图 1</h4><div class="sub-parameter-editor"></div></div></div></details>
    <p class="indicator-status section-note" role="status"></p>
    <details class="section-note"><summary>指标口径</summary><p>全部主副图周期以日线为基准。分钟线按每日240分钟换算；周线按5个交易日，月线按20个交易日近似换算，四舍五入且至少1根，回归至少2根。换算保持近似观察时长，指标仍按当前周期的实际K线计算。MA/EMA/WMA/HMA/DEMA/TEMA共用周期，VWMA独立设置；顾比、通道及副图参数也可编辑。新高新低范围直接按当前K线周期计算，不参与换算；日量能背景仍按交易日计算，筹码日期及指标系数不变。指标使用全部已加载有效K线，不随缩放或时段显隐重算；历史不足或缺失时留空，暖机后恢复。</p></details>
    </div></section>
    <section class="panel candle-color-section"><div class="section-heading"><h3>配色基准</h3></div><div class="chart-settings-body candle-color-toolbar"><label class="indicator-picker">普通配色方式<select class="candle-color-style" aria-label="普通配色方式"><option value="segments">跨基准分段着色</option><option value="whole">按所选价格整根着色</option></select></label><p class="section-note candle-price-rule"></p><label class="chart-background-setting" title="统一控制新高新低、天量地量、缺口及副图信号背景和标注"><input class="chart-background-enabled" type="checkbox">显示背景色块</label><div class="candle-style-buttons" role="group" aria-label="K线样式"><strong>K线样式</strong>${Object.entries(indicators.candleStyleNames).map(([style, label]) =>
      `<button class="btn candle-style-button" type="button" data-candle-style="${style}" aria-pressed="${chartSettings.candleStyle === style}" title="${escapeHTML(indicators.candleStyleDescriptions[style])}">${label}</button>`).join("")}</div><p class="candle-style-rule section-note" aria-live="polite"></p><select class="candle-color-select" aria-label="K线配色基准">${indicators.colorModes.map(mode => `<option value="${mode}">${colorLabels[mode]}</option>`).join("")}</select><div class="candle-color-buttons" role="group" aria-label="K线配色切换">${indicators.colorModes.filter(mode => mode !== "openingTrend").map(mode =>
      `<button class="btn candle-color-button" type="button" data-color-mode="${mode}" aria-pressed="${chartSettings.colorMode === mode}" title="${escapeHTML(indicators.colorNames[mode])}">${colorLabels[mode]}</button>`).join("")}</div><strong class="opening-trend-heading">开盘走势 · 可多选</strong><div class="opening-trend-color-buttons" role="group" aria-label="开盘走势 · 可多选">${indicators.openingTrendOrder.map(trend =>
      `<button class="btn candle-color-button" type="button" data-opening-trend="${trend}" aria-pressed="${chartSettings.colorMode === "openingTrend" && chartSettings.openingTrends.includes(trend)}">${indicators.openingTrendNames[trend]}</button>`).join("")}</div><p class="candle-color-rule section-note" aria-live="polite"></p>
    <details class="section-note"><summary>配色说明</summary><p>分钟／日线的前收盘、最低价、最高价、开盘价按前一条有效日线比较；周／月线按上一根对应周／月K线比较。今日／本周／本月开盘价使用本周期开盘：分钟图取当天首根开盘，日、周、月图取当前K线开盘。“今日开盘比昨日开盘”和“今日开盘比昨日收盘”按开盘相对对应基准的涨跌统一着色，高于为红、低于为绿、相等为灰，色深按开盘涨跌幅；分钟图全天K线和量额柱共用结果，周、月及涨跌段使用本周期开盘与可靠的上一周期开盘或收盘比较。首根模式让分钟图当天第一根与昨收比较，后续与首根最高价或最低价比较；日、周、月每周期仅一根，均与前收盘比较。缺少基准或开盘数据时灰色，不用后续K线替代首根。其他模式的实体和影线可在基准处红绿分色，成交量颜色使用收盘相对同一基准，量额柱的空心／实心仍由本根开收决定。开盘走势支持四项多选，按本周期开盘与前收判断高低开，再按当前收盘与本周期开盘判断走高走低：高开高走红、低开低走绿、高开低走橙、低开高走蓝；可同时突出所选类别，未选中、平开、持平或缺数据为灰色；全部取消仍保持开盘走势模式并全部显示灰色。普通配色与开盘走势切换会记住组合。方向键及Home/End只移动焦点，Enter／空格切换选择。分钟图逐根判断，不使用当天未来收盘，所需首根缺失不改用后续开盘，色深按收盘相对本周期开盘的绝对幅度。幅度越大颜色越深，20%及以上最深。</p></details></div></section>
    <section class="panel record-settings"><div class="section-heading"><h3>新高新低与量能背景</h3><label class="record-toggle" title="背景开关（D）"><input class="record-enabled" type="checkbox" aria-keyshortcuts="D">显示</label></div><div class="chart-settings-body record-settings-body">
      <fieldset><legend>标识类型</legend>${Object.entries(indicators.recordTypes).map(([type, value]) =>
        `<label><input class="record-type" type="checkbox" data-record-type="${type}"><i style="background:${value.color}" aria-hidden="true"></i>${value.label}</label>`).join("")}</fieldset>
      <fieldset class="record-price-ranges"><legend>价格比较范围（<span class="record-price-unit"></span>）</legend>${["high", "low"].map(type =>
        `<div class="record-price-range"><strong>${indicators.recordTypes[type].label}</strong><label>最小<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="min" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最小周期"></label><label>最大<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="max" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最大周期"></label></div>`).join("")}</fieldset>
      <fieldset class="record-price-ranges record-volume-ranges"><legend>量能比较范围（交易日）</legend>${["volumeHigh", "volumeLow"].map(type =>
        `<div class="record-price-range"><strong>${indicators.recordTypes[type].label}</strong><label>最小<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="min" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最小周期"></label><label>最大<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="max" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最大周期"></label></div>`).join("")}</fieldset>
      <p class="record-range-status section-note" role="status" aria-live="polite"></p>
      <p class="section-note">实际最长周期 · 周期越长，背景越高、颜色越深</p><details class="section-note"><summary>背景说明</summary><p>四种信号分别设置最小、最大范围，默认3—480，可设置1—${indicators.recordRangeMax}整数。新高用最高价、新低用最低价严格比较此前K线，日线按交易日，分钟线按根数，周线按周，月线按月。天量、地量用完整交易日成交量严格比较此前日量，所有图表均按交易日计数，分钟图须全天时段完整，周/月图取期末交易日信号。不含当前根或当日，相等不算突破。数字显示实际最长周期，低于下限不显示，达到上限则封顶；使用全部已加载历史，残缺数据切断连续历史，仅显示已验证周期。新高贴主图底部、新低贴顶部；天量、地量均贴副图顶部。价格背景高度按各自比较范围从20px线性增加到主图80%，量能背景仍从副图10%线性增加到50%；达到最大周期封顶，最小与最大周期相同则使用各自最大高度；颜色深度仍随实际周期变化，不透明度为2%—30%。缩放和时段显隐不改变计算。</p></details>
    </div></section>`;
  let settingsMainSelection = null, settingsSubSelection = null, settingsEditedPane = null;
  function renderChartSettings(syncParameters = true) {
    const changedEditor = settingsEditedPane !== chartSettings.activeSubPane || settingsSubSelection !== chartSettings.subIndicator;
    settingsEditedPane = chartSettings.activeSubPane;
    renderSubPaneControls(chartSettingsRoot);
    chartSettingsRoot.querySelector(".active-sub-pane").value = chartSettings.activeSubPane;
    for (const heading of chartSettingsRoot.querySelectorAll(".sub-pane-editing, .sub-parameter-heading")) heading.textContent = "正在编辑副图 " + chartSettings.activeSubPane;
    const parameters = indicatorParameters.resolveParameters(chartSettings, timeframe);
    const subParameters = indicatorParameters.resolveParameters(chartSettings.subPanes[chartSettings.activeSubPane - 1], timeframe);
    chartSettingsRoot.querySelector(".change-amplitude-filter").hidden = chartSettings.subIndicator !== "changeAmplitude";
    for (const input of chartSettingsRoot.querySelectorAll("[data-change-amplitude-threshold]")) {
      if (document.activeElement !== input || syncParameters) input.value = chartSettings.changeAmplitudeFilter[input.dataset.changeAmplitudeThreshold];
    }
    chartSettingsRoot.querySelector(".change-amplitude-top-mode").value = chartSettings.changeAmplitudeTop.mode;
    const topPercent = chartSettingsRoot.querySelector(".change-amplitude-top-percent");
    if (document.activeElement !== topPercent || syncParameters) topPercent.value = chartSettings.changeAmplitudeTop.percent;
    chartSettingsRoot.querySelector(".range-return-filter").hidden = chartSettings.subIndicator !== "rangeReturn";
    chartSettingsRoot.querySelector(".range-return-top-mode").value = chartSettings.rangeReturnTop.mode;
    const rangeTopPercent = chartSettingsRoot.querySelector(".range-return-top-percent");
    if (document.activeElement !== rangeTopPercent || syncParameters || changedEditor) rangeTopPercent.value = chartSettings.rangeReturnTop.percent;
    if (syncParameters || changedEditor) chartSettingsRoot.querySelector(".range-return-status").textContent = "";
    priceSourceEditor.render();
    chartSettingsRoot.querySelector(".candle-color-style").value = chartSettings.colorStyle;
    chartSettingsRoot.querySelector(".candle-price-rule").textContent = "整根配色实际价格：" + indicatorParameters.priceSummary(chartSettings, "color") + "；K线与量额柱同步。开盘走势及开盘比较预设保持固定含义。";
    chartSettingsRoot.querySelector(".candle-color-select").value = chartSettings.colorMode;
    chartSettingsRoot.querySelector(".cost-settings > summary").textContent = "筹码与成本 · " + (chartSettings.chipSource === "local" ? "本地估算" : "Tushare");
    chartSettingsRoot.querySelector(".chip-source").value = chartSettings.chipSource;
    chartSettingsRoot.querySelector(".sub-reference-enabled").checked = chartSettings.subDisplay.references;
    chartSettingsRoot.querySelector(".sub-state-enabled").checked = chartSettings.subDisplay.states;
    chartSettingsRoot.querySelector(".event-marker-style").value = indicators.sharedMarkerStyle(chartSettings);
    chartSettingsRoot.querySelectorAll(".marker-class-style").forEach(select => { select.value = indicators.markerStyleFor(chartSettings, select.dataset.markerKind); });
    chartSettingsRoot.querySelector(".indicator-event-enabled").checked = chartSettings.events.enabled;
    const eventMetrics = window.KlineIndicatorStats.catalog(chartSettings, timeframe, chartSettings.events.lookbacks).metrics;
    if (!eventMetrics.some(row => row.id === chartSettings.events.metric)) chartSettings.events.metric = eventMetrics.find(row => row.id.startsWith(chartSettings.events.metric.split(":")[0] + ":"))?.id || "record:" + chartSettings.events.lookbacks[0];
    chartSettingsRoot.querySelector(".indicator-event-metric").innerHTML = eventMetrics.map(row => `<option value="${escapeHTML(row.id)}">${escapeHTML(row.name)}</option>`).join("");
    chartSettingsRoot.querySelector(".indicator-event-metric").value = chartSettings.events.metric;
    const eventMetric = eventMetrics.find(row => row.id === chartSettings.events.metric);
    for (const input of chartSettingsRoot.querySelectorAll(".indicator-event-type")) { input.checked = chartSettings.events.types.includes(input.dataset.eventType); input.disabled = !eventMetric?.states.includes(input.dataset.eventType); }
    for (const input of chartSettingsRoot.querySelectorAll(".indicator-event-lookback")) input.checked = chartSettings.events.lookbacks.includes(Number(input.value));
    chartSettingsRoot.querySelector(".chip-lookback").value = String(chartSettings.chipLookback);
    chartSettingsRoot.querySelector(".chip-lookback-label").hidden = chartSettings.chipSource !== "local";
    if (syncParameters) { parameterEditor.discardDrafts(); mainParameterEditor.discardDrafts(); } else { parameterEditor.render(); mainParameterEditor.render(); }
    if (!chartSettings.overlays.some(indicatorParameters.groupFor)) mainParameterEditor.suspend();
    const describe = (kind, descriptions) => {
      const group = indicatorParameters.groupFor(kind);
      return descriptions[kind] + (group ? " 当前" + PERIODS[timeframe] + "参数：" + indicatorParameters.summary(group,
        (descriptions === indicators.subDescriptions ? subParameters : parameters)[group]) + "根。" : "") + (indicatorParameters.priceRoles[kind] ? " 生效价格：" + indicatorParameters.priceSummary(chartSettings, kind) + "。高低价输入倒置的样本留空。" : "");
    };
    for (const [selector, names] of [[".main-indicator-select", indicators.overlayNames], [".sub-indicator-select", indicators.subNames]]) {
      for (const option of chartSettingsRoot.querySelector(selector).options) if (Object.hasOwn(names, option.value)) option.textContent = indicatorParameters.name(option.value, names,
        names === indicators.subNames ? subParameters : parameters);
    }
    for (const input of chartSettingsRoot.querySelectorAll(".chart-overlay")) input.checked = chartSettings.overlays.includes(input.dataset.overlay);
    for (const input of chartSettingsRoot.querySelectorAll(".cost-overlay-toggle")) input.checked = chartSettings.overlays.includes(input.dataset.overlay);
    for (const input of chartSettingsRoot.querySelectorAll(".chip-line-toggle")) {
      input.checked = chartSettings.chipLines.includes(input.dataset.chipLine);
      input.disabled = !chartSettings.overlays.includes("chipCost");
    }
    chartSettingsRoot.querySelector(".cost-timeframe-note").textContent = "当前" + PERIODS[timeframe] + " VWMA：" + [...new Set(parameters.vwma.periods)].join("/") + "根。";
    chartSettingsRoot.querySelector(".record-enabled").checked = chartSettings.records.enabled;
    chartSettingsRoot.querySelector(".chart-background-enabled").checked = chartSettings.showBackgroundBlocks;
    chartSettingsRoot.querySelector(".record-price-unit").textContent = indicators.recordUnit(timeframe) === "日" ? "交易日" : indicators.recordUnit(timeframe);
    chartSettingsRoot.querySelector(".record-range-status").textContent = "";
    for (const input of chartSettingsRoot.querySelectorAll(".record-range")) {
      const ranges = input.dataset.recordRangeType.startsWith("volume") ? chartSettings.records.volumeRanges : chartSettings.records.priceRanges;
      input.value = ranges[input.dataset.recordRangeType][input.dataset.recordRangeBound];
    }
    for (const input of chartSettingsRoot.querySelectorAll(".record-type")) input.checked = chartSettings.records.types.includes(input.dataset.recordType);
    const mainMode = !chartSettings.overlays.length ? "none" : chartSettings.overlays.length === 1 ? chartSettings.overlays[0] : "custom";
    chartSettingsRoot.querySelector(".main-indicator-select").value = mainMode;
    chartSettingsRoot.querySelector(".sub-indicator-select").value = chartSettings.subIndicator;
    chartSettingsRoot.querySelector(".main-indicator-description").textContent = mainMode === "none" ? "显示纯K线；可在下方展开多指标叠加。" : mainMode === "custom" ? "通过下方复选项增减叠加指标。" : describe(mainMode, indicators.overlayDescriptions);
    chartSettingsRoot.querySelector(".sub-indicator-description").textContent = describe(chartSettings.subIndicator, indicators.subDescriptions);
    for (const button of chartSettingsRoot.querySelectorAll(".main-indicator-button")) button.setAttribute("aria-pressed", String(button.dataset.mainMode === mainMode));
    for (const button of chartSettingsRoot.querySelectorAll(".sub-indicator-button")) button.setAttribute("aria-pressed", String(button.dataset.subMode === chartSettings.subIndicator));
    if (settingsMainSelection !== mainMode) {
      revealIndicatorButton(chartSettingsRoot.querySelector('.main-indicator-button[aria-pressed="true"]'));
      settingsMainSelection = mainMode;
    }
    if (settingsSubSelection !== chartSettings.subIndicator) {
      revealIndicatorButton(chartSettingsRoot.querySelector('.sub-indicator-button[aria-pressed="true"]'));
      settingsSubSelection = chartSettings.subIndicator;
    }
    const custom = chartSettingsRoot.querySelector(".main-indicator-custom");
    custom.hidden = mainMode !== "custom";
    custom.textContent = mainMode === "custom" ? "叠加：" + chartSettings.overlays.map(key => mainLabels[key]).join(" + ") : "";
    const colorLabels = indicators.colorLabelsForPeriod(timeframe), colorNames = indicators.colorNamesForPeriod(timeframe);
    for (const option of chartSettingsRoot.querySelector(".candle-color-select").options) option.textContent = colorLabels[option.value];
    for (const button of chartSettingsRoot.querySelectorAll("[data-color-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset.colorMode === chartSettings.colorMode));
      button.textContent = colorLabels[button.dataset.colorMode];
      button.title = colorNames[button.dataset.colorMode];
    }
    for (const button of chartSettingsRoot.querySelectorAll("[data-opening-trend]")) {
      button.setAttribute("aria-pressed", String(chartSettings.colorMode === "openingTrend" && chartSettings.openingTrends.includes(button.dataset.openingTrend)));
      button.title = indicators.openingTrendNames[button.dataset.openingTrend] + "：Enter／空格切换选择，方向键及Home／End移动焦点。";
    }
    chartSettingsRoot.querySelector(".candle-color-rule").textContent = colorNames[chartSettings.colorMode]
      + (chartSettings.colorMode === "openingTrend" ? chartSettings.openingTrends.length
        ? "已选：" + chartSettings.openingTrends.map(trend => indicators.openingTrendNames[trend]).join("、") + "。"
        : "未选择开盘走势，全部灰色。" : "");
    for (const button of chartSettingsRoot.querySelectorAll(".candle-style-button")) button.setAttribute("aria-pressed", String(button.dataset.candleStyle === chartSettings.candleStyle));
    chartSettingsRoot.querySelector(".candle-style-rule").textContent = indicators.candleStyleDescriptions[chartSettings.candleStyle] + "颜色与色深沿用所选配色基准。";
    for (const group of chartSettingsRoot.querySelectorAll(".indicator-options, .candle-color-buttons, .candle-style-buttons")) {
      const buttons = [...group.querySelectorAll("button")], active = buttons.find(button => button.getAttribute("aria-pressed") === "true") || buttons[0];
      for (const button of buttons) button.tabIndex = button === active ? 0 : -1;
    }
    const trendButtons = [...chartSettingsRoot.querySelectorAll("[data-opening-trend]")];
    const focusedTrend = trendButtons.find(button => button === document.activeElement)
      || trendButtons.find(button => button.tabIndex === 0) || trendButtons[0];
    for (const button of trendButtons) button.tabIndex = button === focusedTrend ? 0 : -1;
    renderChipCostStatus();
  }
  const chartCosts = window.createChartCosts({ request: requestData, onChange() {
    renderChipCostStatus(); app.querySelector(".stock-view")?.syncReferenceMarkers?.();
  } });
  function renderChipCostStatus() {
    const state = chartCosts.getSnapshot(), enabled = chartSettings.overlays.includes("chipCost");
    const status = chartSettingsRoot.querySelector(".chip-cost-status");
    status.textContent = !enabled ? chartSettings.chipSource === "local" ? "启用后计算本地估算成本" : "启用后加载Tushare每日筹码" : state.status === "loading" ? chartSettings.chipSource === "local" ? "正在计算本地筹码估算…" : "正在加载筹码…"
      : state.status === "error" ? state.error : state.status === "ready"
        ? (state.meta.estimated ? "本地估算 · " + state.meta.lookback + "交易日" : "Tushare") + " · 截至 " + (state.meta.dataEnd || "暂无数据") + (state.meta.cache ? " · 缓存" : "")
          + (state.meta.notice ? " · " + state.meta.notice : "")
          + (state.meta.warning ? " · " + state.meta.warning : "") + (state.meta.factorWarning ? " · " + state.meta.factorWarning : "")
        : "等待当前股票行情";
    chartSettingsRoot.querySelector(".chip-cost-retry").disabled = !enabled || state.status === "loading" || !app.querySelector(".stock-view")?.stockData?.bars.length;
    window.KlineDataStatus?.setContext({ chipsEnabled: enabled });
  }
  function syncChipCosts(refresh = false, commit = false) {
    if (!commit && app.getAttribute("aria-busy") === "true") return;
    const view = app.querySelector(".stock-view"), stock = view?.stockData;
    const enabled = chartSettings.overlays.includes("chipCost") && !isIndexKey(stock?.key) && isChartView() && stock?.key === activeKey && stock?.bars.length
      && (stock.meta?.period || "30") === timeframe && views.get(stockCacheKey()) === view;
    chartCosts.setContext(enabled ? { key: stock.key, year: YEAR, mode: adjustment,
      anchorDate: stock.meta?.factorAnchorDate || stock.bars.at(-1).date, source: chartSettings.chipSource, lookback: chartSettings.chipLookback } : null, refresh);
  }
  function setMarkerStyle(value, kind) {
    const markerStyles = Object.fromEntries(Object.keys(indicators.markerKinds).map(key =>
      [key, !kind || key === kind ? value : indicators.markerStyleFor(chartSettings, key)]));
    return applyChartSettings({ ...chartSettings, markerStyle: kind ? chartSettings.markerStyle : value, markerStyles });
  }
  function applyChartSettings(value, syncParameters = false, message = "图表设置已保存") {
    const status = chartSettingsRoot.querySelector(".indicator-status");
    try {
      let candidate = value;
      if (value.subPanes === chartSettings.subPanes && value.activeSubPane === chartSettings.activeSubPane) {
        const patch = {};
        for (const field of ["subIndicator", "subDisplay", "changeAmplitudeFilter", "changeAmplitudeTop", "rangeReturnTop"]) if (value[field] !== chartSettings[field]) patch[field] = value[field];
        if (Object.keys(patch).length) {
          if (patch.subIndicator) patch.visible = true;
          candidate = indicators.updateSubPane(value, value.activeSubPane, patch);
        }
      }
      const next = indicators.activateSubPane(indicators.normalizeSettings(candidate));
      const commonChanged = JSON.stringify([chartSettings.overlays, chartSettings.dailyParameters, chartSettings.periodOverrides, chartSettings.priceSources, chartSettings.records, chartSettings.events])
        !== JSON.stringify([next.overlays, next.dailyParameters, next.periodOverrides, next.priceSources, next.records, next.events]);
      chartSettings = next;
      if (commonChanged) { indicatorStatistics?.settingsChanged(); chartStatisticsMarkers?.contextChanged(); }
      try { localStorage.setItem(INDICATORS_KEY, JSON.stringify(next)); status.textContent = message; }
      catch { status.textContent = "浏览器无法保存，图表设置仅在本次打开页面内保留。"; }
      renderChartSettings(syncParameters); syncChipCosts(); app.querySelector(".stock-view")?.syncReferenceMarkers?.();
      chartMarkers.syncMarkerStyle(); chartStatisticsMarkers?.syncMarkerStyle(); stockEventMarkers?.syncStyle(); tradingSystem?.syncMarkerStyle(); stockComparison?.markersChanged();
      return true;
    } catch (error) { status.textContent = error.message; return false; }
  }
  function renderSubPaneControls(root) {
    const container = root.querySelector(".sub-pane-switches");
    if (!container.children.length) container.innerHTML = chartSettings.subPanes.map((pane, index) =>
      `<button class="btn" type="button" data-toggle-sub-pane="${index + 1}" aria-keyshortcuts="Alt+${index + 1}"></button>`).join("");
    chartSettings.subPanes.forEach((pane, index) => {
      const button = container.children[index];
      const name = pane.subIndicator === "changeAmplitude" ? indicators.subNames[pane.subIndicator] : subLabels[pane.subIndicator] || indicators.subNames[pane.subIndicator];
      button.textContent = `${index + 1} ${name} · ${pane.visible ? "显示" : "隐藏"}`;
      button.setAttribute("aria-pressed", String(pane.visible)); button.title = `Alt+${index + 1} 切换副图 ${index + 1} 显隐`;
    });
  }
  function toggleSubPane(number) {
    if (app.getAttribute("aria-busy") === "true") return;
    const pane = chartSettings.subPanes[number - 1];
    applyChartSettings(indicators.updateSubPane(chartSettings, number, { visible: !pane.visible }), false, "副图 " + number + (pane.visible ? "已隐藏" : "已显示"));
  }
  function selectSubPane(number) {
    if (number === chartSettings.activeSubPane || app.getAttribute("aria-busy") === "true") return;
    applyChartSettings(indicators.activateSubPane(chartSettings, number), false, "正在编辑副图 " + number);
  }
  function setSubIndicator(subIndicator) {
    applyChartSettings(indicators.updateSubPane(chartSettings, chartSettings.activeSubPane, { subIndicator, visible: true }));
  }
  const editorStatus = message => { chartSettingsRoot.querySelector(".indicator-status").textContent = message; };
  const priceSourceEditor = window.createPriceSourceEditor({ root: chartSettingsRoot.querySelector(".chart-price-source-editor"),
    getSettings: () => chartSettings, onApply: (settings, message) => applyChartSettings(settings, false, message), onStatus: editorStatus });
  const mainParameterEditor = window.createIndicatorParameterEditor({ root: chartSettingsRoot.querySelector(".main-parameter-editor"),
    getSettings: () => chartSettings, getPeriod: () => timeframe, getContext: () => "main",
    getGroups: () => [...new Set(chartSettings.overlays.map(indicatorParameters.groupFor).filter(Boolean))],
    onApply: (settings, message) => applyChartSettings(settings, false, message), onStatus: editorStatus });
  const parameterEditor = window.createIndicatorParameterEditor({ root: chartSettingsRoot.querySelector(".sub-parameter-editor"),
    getSettings: () => chartSettings.subPanes[chartSettings.activeSubPane - 1], getPeriod: () => timeframe,
    getContext: () => "sub:" + chartSettings.activeSubPane + ":" + chartSettings.subIndicator,
    getLabel: () => "副图 " + chartSettings.activeSubPane + " · ",
    getGroups: () => [indicatorParameters.groupFor(chartSettings.subIndicator)].filter(Boolean),
    onApply: (pane, message) => applyChartSettings(indicators.updateSubPane(chartSettings, chartSettings.activeSubPane, pane), false, message),
    onStatus: editorStatus });
  function cycleChartSetting(key, step) {
    if (key === "c") {
      const keys = indicators.colorModes, index = keys.indexOf(chartSettings.colorMode);
      applyChartSettings({ ...chartSettings, colorMode: keys[(index + step + keys.length) % keys.length] });
      return;
    }
    const select = chartSettingsRoot.querySelector(key === "m" ? ".main-indicator-select" : ".sub-indicator-select");
    const options = [...select.options].filter(option => !option.disabled), current = options.findIndex(option => option.value === select.value);
    const index = current < 0 ? step > 0 ? 0 : options.length - 1 : (current + step + options.length) % options.length;
    select.value = options[index].value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function selectMainIndicator(mode) {
    const costs = chartSettings.overlays.filter(key => ["chipCost", "vwma"].includes(key));
    const overlays = mode === "none" ? [] : ["chipCost", "vwma"].includes(mode)
      ? [...chartSettings.overlays, mode] : [mode, ...costs];
    applyChartSettings({ ...chartSettings, overlays });
  }
  bindIndicatorStrips(chartSettingsRoot);
  chartSettingsRoot.addEventListener("change", event => {
    if (event.target.matches(".chart-background-enabled")) applyChartSettings({ ...chartSettings, showBackgroundBlocks: event.target.checked });
    if (event.target.matches(".active-sub-pane")) { selectSubPane(Number(event.target.value)); return; }
    if (event.target.matches(".change-amplitude-top-mode")) {
      applyChartSettings({ ...chartSettings, changeAmplitudeTop: { ...chartSettings.changeAmplitudeTop, mode: event.target.value } });
    }
    if (event.target.matches(".range-return-top-mode")) {
      applyChartSettings({ ...chartSettings, rangeReturnTop: { ...chartSettings.rangeReturnTop, mode: event.target.value } });
    }
    if (event.target.matches(".event-marker-style")) setMarkerStyle(event.target.value);
    if (event.target.matches(".marker-class-style")) setMarkerStyle(event.target.value, event.target.dataset.markerKind);
    if (event.target.matches(".indicator-event-enabled, .indicator-event-metric, .indicator-event-type, .indicator-event-lookback")) {
      const lookbacks = [...chartSettingsRoot.querySelectorAll(".indicator-event-lookback:checked")].map(input => Number(input.value));
      if (!lookbacks.length) { event.target.checked = true; chartSettingsRoot.querySelector(".indicator-status").textContent = "至少保留一个突破窗口。"; return; }
      const metrics = window.KlineIndicatorStats.catalog(chartSettings, timeframe, lookbacks).metrics;
      let metric = chartSettingsRoot.querySelector(".indicator-event-metric").value;
      if (!metrics.some(row => row.id === metric)) metric = "record:" + lookbacks[0];
      applyChartSettings({ ...chartSettings, events: { enabled: chartSettingsRoot.querySelector(".indicator-event-enabled").checked, metric, lookbacks,
        types: [...chartSettingsRoot.querySelectorAll(".indicator-event-type:checked")].map(input => input.dataset.eventType) } });
    }
    const fromPointer = event.target.matches("select") && pointerSelect === event.target;
    if (fromPointer) pointerSelect = null;
    if (event.target.matches(".chip-source")) applyChartSettings({ ...chartSettings, chipSource: event.target.value });
    if (event.target.matches(".candle-color-style")) applyChartSettings({ ...chartSettings, colorStyle: event.target.value });
    if (event.target.matches(".candle-color-select")) applyChartSettings({ ...chartSettings, colorMode: event.target.value });
    if (event.target.matches(".chip-lookback")) applyChartSettings({ ...chartSettings, chipLookback: Number(event.target.value) });
    if (event.target.matches(".cost-overlay-toggle")) applyChartSettings({ ...chartSettings,
      overlays: event.target.checked ? [...chartSettings.overlays, event.target.dataset.overlay] : chartSettings.overlays.filter(key => key !== event.target.dataset.overlay) });
    if (event.target.matches(".chip-line-toggle")) applyChartSettings({ ...chartSettings,
      chipLines: [...chartSettingsRoot.querySelectorAll(".chip-line-toggle:checked")].map(input => input.dataset.chipLine) });
    if (event.target.matches(".main-indicator-select") && event.target.value !== "custom") selectMainIndicator(event.target.value);
    if (event.target.matches(".sub-indicator-select")) setSubIndicator(event.target.value);
    if (event.target.matches(".sub-reference-enabled, .sub-state-enabled")) applyChartSettings({ ...chartSettings, subDisplay: {
      references: chartSettingsRoot.querySelector(".sub-reference-enabled").checked, states: chartSettingsRoot.querySelector(".sub-state-enabled").checked } });
    if (event.target.matches(".chart-overlay")) applyChartSettings({ ...chartSettings,
      overlays: [...chartSettingsRoot.querySelectorAll(".chart-overlay:checked")].map(input => input.dataset.overlay) });
    if (event.target.matches(".record-range")) {
      try {
        applyChartSettings(readRecordRangeSettings());
      } catch (error) { chartSettingsRoot.querySelector(".record-range-status").textContent = error.message; return; }
    }
    if (event.target.matches(".record-enabled, .record-type")) applyChartSettings({ ...chartSettings, records: {
      ...chartSettings.records,
      enabled: chartSettingsRoot.querySelector(".record-enabled").checked,
      types: [...chartSettingsRoot.querySelectorAll(".record-type:checked")].map(input => input.dataset.recordType) } });
    if (fromPointer) focusChart();
  });
  function readRecordRangeSettings() {
    const priceRanges = { high: {}, low: {} }, volumeRanges = { volumeHigh: {}, volumeLow: {} };
    for (const input of chartSettingsRoot.querySelectorAll(".record-range")) {
      const ranges = input.dataset.recordRangeType.startsWith("volume") ? volumeRanges : priceRanges;
      ranges[input.dataset.recordRangeType][input.dataset.recordRangeBound] = input.valueAsNumber;
    }
    return indicators.normalizeSettings({ ...chartSettings, records: { ...chartSettings.records, priceRanges, volumeRanges } });
  }
  chartSettingsRoot.addEventListener("input", event => {
    if (event.target.matches(".range-return-top-percent")) {
      const status = chartSettingsRoot.querySelector(".range-return-status"), percent = event.target.valueAsNumber;
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        status.textContent = "Top百分比须为大于0且不超过100的有限数；保留上次有效过滤设置。";
        return;
      }
      if (applyChartSettings({ ...chartSettings, rangeReturnTop: { ...chartSettings.rangeReturnTop, percent } })) status.textContent = "";
      return;
    }
    if (event.target.matches(".change-amplitude-top-percent")) {
      const status = chartSettingsRoot.querySelector(".change-amplitude-status"), percent = event.target.valueAsNumber;
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        status.textContent = "Top百分比须为大于0且不超过100的有限数；保留上次有效过滤设置。";
        return;
      }
      if (applyChartSettings({ ...chartSettings, changeAmplitudeTop: { ...chartSettings.changeAmplitudeTop, percent } })) status.textContent = "";
      return;
    }
    if (event.target.matches("[data-change-amplitude-threshold]")) {
      const status = chartSettingsRoot.querySelector(".change-amplitude-status");
      const inputs = [...chartSettingsRoot.querySelectorAll("[data-change-amplitude-threshold]")];
      if (inputs.some(input => !Number.isFinite(input.valueAsNumber) || input.valueAsNumber < 0)) {
        status.textContent = "阈值须为非负有限数，单位为%；保留上次有效过滤设置。";
        return;
      }
      if (applyChartSettings({ ...chartSettings, changeAmplitudeFilter: Object.fromEntries(inputs.map(input => [input.dataset.changeAmplitudeThreshold, input.valueAsNumber])) })) status.textContent = "";
      return;
    }
    if (!event.target.matches(".record-range")) return;
    try { readRecordRangeSettings(); chartSettingsRoot.querySelector(".record-range-status").textContent = ""; }
    catch (error) { chartSettingsRoot.querySelector(".record-range-status").textContent = error.message; }
  });
  chartSettingsRoot.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button?.dataset.toggleSubPane) { toggleSubPane(Number(button.dataset.toggleSubPane)); return; }
    if (button?.matches(".range-return-clear")) {
      applyChartSettings({ ...chartSettings, rangeReturnTop: { mode: "off", percent: 10 } });
      chartSettingsRoot.querySelector(".range-return-top-percent").value = "10";
      chartSettingsRoot.querySelector(".range-return-status").textContent = "";
    }
    if (button?.matches(".change-amplitude-clear")) {
      applyChartSettings({ ...chartSettings, changeAmplitudeFilter: { change: 0, amplitude: 0 }, changeAmplitudeTop: { mode: "off", percent: 10 } });
      for (const input of chartSettingsRoot.querySelectorAll("[data-change-amplitude-threshold]")) input.value = "0";
      chartSettingsRoot.querySelector(".change-amplitude-top-percent").value = "10";
      chartSettingsRoot.querySelector(".change-amplitude-status").textContent = "";
    }
    if (button?.dataset.colorMode) applyChartSettings({ ...chartSettings, colorMode: button.dataset.colorMode });
    if (button?.dataset.openingTrend) {
      const trend = button.dataset.openingTrend;
      const openingTrends = chartSettings.colorMode === "openingTrend" && chartSettings.openingTrends.includes(trend)
        ? chartSettings.openingTrends.filter(value => value !== trend) : [...chartSettings.openingTrends, trend];
      applyChartSettings({ ...chartSettings, colorMode: "openingTrend", openingTrends });
    }
    if (button?.dataset.candleStyle) applyChartSettings({ ...chartSettings, candleStyle: button.dataset.candleStyle });
    if (button?.dataset.mainMode) selectMainIndicator(button.dataset.mainMode);
    if (button?.dataset.subMode) setSubIndicator(button.dataset.subMode);
    if (event.detail > 0 && (button?.dataset.colorMode || button?.dataset.candleStyle || button?.dataset.mainMode || button?.dataset.subMode)) focusChart();
  });
  chartSettingsRoot.querySelector(".opening-trend-color-buttons").addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
    const buttons = [...event.currentTarget.querySelectorAll("button")], current = buttons.indexOf(event.target.closest("button"));
    if (current < 0) return;
    if (["Enter", " "].includes(event.key)) { event.preventDefault(); buttons[current].click(); return; }
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : Object.hasOwn(steps, event.key) ? (current + steps[event.key] + buttons.length) % buttons.length : null;
    if (index === null) return;
    event.preventDefault();
    for (const button of buttons) button.tabIndex = button === buttons[index] ? 0 : -1;
    buttons[index].focus({ preventScroll: true });
  });
  for (const group of chartSettingsRoot.querySelectorAll(".indicator-options, .candle-color-buttons, .candle-style-buttons")) group.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
    const buttons = [...group.querySelectorAll("button")], current = buttons.indexOf(event.target.closest("button"));
    if (current < 0) return;
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : Object.hasOwn(steps, event.key) ? (current + steps[event.key] + buttons.length) % buttons.length : null;
    if (index === null) return;
    event.preventDefault(); buttons[index].click(); buttons[index].focus({ preventScroll: true });
  });
  chartSettingsRoot.querySelector(".indicator-reset").addEventListener("click", () => applyChartSettings(indicators.defaults(), true));
  chartSettingsRoot.querySelector(".chip-cost-retry").addEventListener("click", () => syncChipCosts(true));
  async function openParameters(vwma = false, sub = false) {
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); }
      catch { return; }
    }
    selectToolTab("primary");
    if (narrowLayout) openMobileSidebar("right");
    else if (!sidebarVisibility.right) toggleSidebar("right");
    if (activeView === "trading" && !sub && !vwma) { tradingSystem?.editParameters(); return; }
    if (!vwma && chartSettings.subIndicator === "changeAmplitude") {
      const input = chartSettingsRoot.querySelector('[data-change-amplitude-threshold="change"]');
      input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); return;
    }
    if (vwma && !chartSettings.overlays.includes("vwma")) applyChartSettings({ ...chartSettings, overlays: [...chartSettings.overlays, "vwma"] });
    chartSettingsRoot.querySelector(".indicator-advanced").open = true;
    parameterEditor.editCurrent(); mainParameterEditor.editCurrent();
    const input = chartSettingsRoot.querySelector(vwma ? ".indicator-vwma-periods" : sub ? ".sub-parameter-editor input" : ".indicator-parameter-editor input");
    const target = input || chartSettingsRoot.querySelector('[data-parameter-target="current"]');
    target.scrollIntoView?.({ block: "nearest" }); target.focus({ preventScroll: true });
  }
  for (const [mode, shortcut] of [["rangeReturn", "B"], ["volume", "Shift+B"]]) {
    const button = chartSettingsRoot.querySelector(`.sub-indicator-button[data-sub-mode="${mode}"]`);
    button.title += "（" + shortcut + "）";
    button.setAttribute("aria-keyshortcuts", shortcut);
  }
  chartSettingsRoot.querySelector(".vwma-edit").addEventListener("click", () => openParameters(true));
  chartSettingsRoot.querySelector(".parameter-edit").addEventListener("click", () => openParameters());
  renderChartSettings();
  tradingSystem = window.createTradingSystem({ settingsRoot: document.getElementById("trading-settings"), resultsRoot: document.getElementById("trading-system"), apiBase: API_BASE, request: requestData,
    getChartPanel: () => app.querySelector(".chart-panel"),
    getChartSettings: () => indicators.normalizeSettings(chartSettings),
    onMarkerStyle: setMarkerStyle,
    getChartWindow: () => app.querySelector(".stock-view")?.getDateWindow?.(),
    onChartWindowChange: (start, count) => app.querySelector(".stock-view")?.setDateWindow?.(start, count),
    getReferenceMarkers: ({ stock, period }, dates) => referenceMarkersForDates(stock, period, dates),
    onResult: (result, display) => app.querySelector(".stock-view")?.setTradingResult?.(result, display),
    onEditRisk: async () => { if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { return; } } selectToolTab("primary"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); tradingSystem.editRisk(); },
    onLocate: index => app.querySelector(".stock-view")?.focusBar?.(index), onReturnToChart: () => focusChart() });
  let preparedScheme = null;
  window.createResearchTools({ root: document.getElementById("research-tools"), year: YEAR,
    capture() {
      if (loading || !activeKey || app.getAttribute("aria-busy") === "true") throw new Error("请等待当前行情加载后保存方案。");
      return { view: activeView, stock: activeKey, adjustment,
        comparisonStock: stockComparison.getHighlighted(),
        comparisonAddedStocks: [...comparisonAddedStocks],
        comparisonFilter: comparisonFilter.capture(),
        filters: { category, market, search: search.value, groups: Object.fromEntries(groupSelections) },
        chart: { ...views.get(stockCacheKey())?.captureState?.(), period: selectedBasePeriod(), cycleEnabled: timeframe === "cycle", cycleBasePeriod, cycleBasis, priceScale, selectedTimes: [...selectionForPeriod(timeframe)], indicators: indicators.normalizeSettings(chartSettings) },
        referenceMarkers: chartMarkers.getSettings(), dailyThresholds: window.dailyReturnStats.getSettings(), statistics: marketStatistics.captureState(activeView === "statistics" && statisticsTab === "slots"),
        statisticsTab, indicatorStatistics: indicatorStatistics.captureState(),
        statisticsMarkers: chartStatisticsMarkers.getSettings(),
        stockEventMarkers: stockEventMarkers.getSettings(),
        ...(activeView === "trading" ? { trading: tradingSystem.capture() } : {}) };
    },
    async validate(value) {
      if (!value || !["chart", "statistics", "trading", "comparison"].includes(value.view) || !["qfq", "hfq", "none"].includes(value.adjustment)
        || !value.filters || !Object.hasOwn(CATEGORY_NAMES, value.filters.category) || !["all", "sh", "sz", "bj"].includes(value.filters.market)
        || typeof value.filters.search !== "string" || !value.filters.groups || typeof value.filters.groups !== "object") throw new Error("方案筛选设置无效。");
      const [catalog, categories] = await Promise.all([requestData("/api/stocks"), requestData("/api/groups")]);
      if (value.comparisonAddedStocks !== undefined && (!Array.isArray(value.comparisonAddedStocks)
        || value.comparisonAddedStocks.some(key => typeof key !== "string" || !(/^\d{6}$/.test(key) || isIndexKey(key))))) throw new Error("方案新增对比对象设置无效。");
      if (value.comparisonFilter !== undefined) comparisonFilter.validate(value.comparisonFilter);
      if (isIndexCategory(value.filters.category) || [value.stock, value.comparisonStock, ...(value.comparisonAddedStocks || [])].some(isIndexKey)) {
        await loadIndustryIndices();
        if (industryIndicesState !== "ready") throw new Error("方案指数目录读取失败：" + industryIndicesError);
      }
      const validInstruments = new Set([...catalog.stocks, ...industryIndices, ...conceptIndices].map(stock => stock.key));
      if (!validInstruments.has(value.stock)) throw new Error(isIndexKey(value.stock) ? "方案中的指数已不存在，请修改方案。" : "方案中的股票已不存在，请修改方案。");
      if ((value.comparisonAddedStocks || []).some(key => !validInstruments.has(key))) throw new Error("方案中的新增对比对象已不存在，请修改方案。");
      for (const [kind, id] of Object.entries(value.filters.groups)) {
        if (!["industry", "concept", "board", "style"].includes(kind) || typeof id !== "string"
          || (id && !categories.groups?.[kind]?.some(group => group.id === id))) throw new Error("方案中的分类已不存在，请修改方案。");
      }
      const chartCycle = savedCycleEnabled(value.chart), chartBase = savedBasePeriod(value.chart);
      if (value.chart?.cycleEnabled !== undefined && typeof value.chart.cycleEnabled !== "boolean") throw new Error("方案涨跌段设置无效。");
      if (value.chart?.cycleBasis !== undefined && !Object.hasOwn(CYCLE_BASES, value.chart.cycleBasis)) throw new Error("方案涨跌段设置无效。");
      if (value.chart?.priceScale !== undefined && !["linear", "log"].includes(value.chart.priceScale)) throw new Error("方案K线价格坐标无效。");
      if (chartCycle) {
        if (value.chart.cycleBasePeriod !== undefined && (!Object.hasOwn(PERIODS, value.chart.cycleBasePeriod) || value.chart.cycleBasePeriod === "cycle")) throw new Error("方案涨跌段设置无效。");
        if (value.chart.anchorStart && (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value.chart.anchorStart)
          || value.chart.anchorStart.slice(0, 10) > TODAY || !Number.isFinite(Date.parse(value.chart.anchorStart.slice(0, 10)))
          || !timesForPeriod(chartBase).includes(value.chart.anchorStart.slice(11)))) throw new Error("方案涨跌段窗口时间无效。");
      }
      if (!Object.hasOwn(PERIODS, value.chart?.period || "30") || !Object.hasOwn(BASE_PERIODS, chartBase) || !Array.isArray(value.chart?.selectedTimes) || value.chart.selectedTimes.some(time => !timesForPeriod(chartBase).includes(time))
        || (value.chart.windowDays !== undefined && (!Number.isInteger(value.chart.windowDays) || value.chart.windowDays < 1))
        || (value.chart.windowBars !== undefined && (!Number.isInteger(value.chart.windowBars) || value.chart.windowBars < 1 || value.chart.windowBars > MAX_DAILY_HISTORY * 48))
        || (!chartCycle && value.chart.anchorStart && (!/^\d{4}-\d{2}-\d{2}$/.test(value.chart.anchorStart) || (!["day", "week", "month"].includes(chartBase) && !value.chart.anchorStart.startsWith(YEAR + "-"))
          || value.chart.anchorStart > TODAY || !Number.isFinite(Date.parse(value.chart.anchorStart))
          || new Date(value.chart.anchorStart + "T00:00:00Z").toISOString().slice(0,10) !== value.chart.anchorStart))) throw new Error("方案图表设置无效。");
      if (["up", "down"].some(key => typeof value.dailyThresholds?.[key] !== "number" || !Number.isFinite(value.dailyThresholds[key]) || value.dailyThresholds[key] < 0)) throw new Error("方案每日阈值无效。");
      if (value.referenceMarkers !== undefined) chartMarkers.validateSettings(value.referenceMarkers);
      if (value.chart.indicators !== undefined) indicators.normalizeSettings(value.chart.indicators);
      if (value.indicatorStatistics !== undefined) indicatorStatistics.validateState(value.indicatorStatistics);
      if (value.statisticsMarkers !== undefined) chartStatisticsMarkers.validateSettings(value.statisticsMarkers);
      if (value.stockEventMarkers !== undefined) stockEventMarkers.validateSettings(value.stockEventMarkers);
      if (value.statisticsTab !== undefined && !["slots", "indicators"].includes(value.statisticsTab)) throw new Error("方案统计页签无效。");
      if (value.trading !== undefined) tradingSystem.validate(value.trading);
      if (value.chart.dailyComparison && ["a", "b"].some(key => typeof value.chart.dailyComparison[key] !== "string")) throw new Error("方案每日对比区间无效。");
      await marketStatistics.validateState(value.statistics);
      preparedScheme = { catalog, categories };
    },
    async restore(value) {
      selectionVersion++; selectionRequest?.abort();
      for (const view of views.values()) view.dispose?.(); views.clear(); summaries.clear();
      stocks = preparedScheme.catalog.stocks; groupsVersion++;
      const valid = new Set(stocks.map(stock => stock.key));
      const validInstruments = new Set([...valid, ...industryIndices.map(index => index.key), ...conceptIndices.map(index => index.key)]);
      comparisonAddedStocks.clear();
      comparisonFilter.activate(false); comparisonFilter.restore(value.comparisonFilter);
      for (const key of value.comparisonAddedStocks || []) if (validInstruments.has(key)) comparisonAddedStocks.add(key);
      groups = Object.fromEntries(["industry", "concept", "board", "style"].map(kind => [kind, preparedScheme.categories.groups[kind].map(group => ({ ...group, section: group.section || CATEGORY_NAMES[kind], members: new Set(group.codes.filter(code => valid.has(code))) }))]));
      groupsState = "ready"; groupWarnings = preparedScheme.categories.meta?.warnings || {};
      tdxWatchlist = (preparedScheme.categories.watchlist || []).filter(code => valid.has(code));
      category = value.filters.category; market = value.filters.market; search.value = value.filters.search;
      groupSelections.clear(); for (const [kind, id] of Object.entries(value.filters.groups)) if (groups[kind]?.some(group => group.id === id)) groupSelections.set(kind, id);
      adjustment = value.adjustment; adjustmentSelect.value = adjustment; page = 0;
      cycleBasePeriod = savedBasePeriod(value.chart); cycleBasis = value.chart.cycleBasis || "close"; timeSelections.delete("cycle");
      priceScale = value.chart.priceScale || "linear";
      timeframe = savedCycleEnabled(value.chart) ? "cycle" : cycleBasePeriod; selected = selectionForPeriod(timeframe);
      selected.clear(); for (const time of value.chart.selectedTimes) selected.add(time);
      sharedWindowDays = value.chart.windowDays || (["day", "week", "month"].includes(timeframe) ? 480 : DEFAULT_WINDOW_DAYS);
      sharedWindowBars = value.chart.windowBars ?? sharedWindowDays * barsPerWindowUnit(timeframe);
      if (value.chart.indicators !== undefined) applyChartSettings(value.chart.indicators, true);
      viewStates.set(stockCacheKey(value.stock), { windowDays: value.chart.windowDays, anchorStart: value.chart.anchorStart, dailyComparison: value.chart.dailyComparison });
      window.dailyReturnStats.setSettings(value.dailyThresholds);
      if (value.referenceMarkers !== undefined) await chartMarkers.restoreSettings(value.referenceMarkers);
      for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === category));
      for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === market));
      document.getElementById("stock-count").textContent = stocks.length;
      renderGroupControls(); renderNavigation();
      await marketStatistics.restoreState(value.statistics);
      statisticsTab = value.statisticsTab || "slots";
      if (value.indicatorStatistics !== undefined) indicatorStatistics.restoreState(value.indicatorStatistics);
      if (value.statisticsMarkers !== undefined) chartStatisticsMarkers.restoreSettings(value.statisticsMarkers);
      if (value.stockEventMarkers !== undefined) stockEventMarkers.restoreSettings(value.stockEventMarkers);
      await selectStock(value.stock, false, false, value.referenceMarkers !== undefined);
      if (value.trading !== undefined) tradingSystem.restore(value.trading);
      showView(value.view, { followComparisonSelection: false });
      if (value.view === "comparison" && value.comparisonStock) stockComparison.highlight(value.comparisonStock);
      preparedScheme = null;
    }
  });
  for (const type of ["click", "input", "change", "keydown", "toggle"]) document.addEventListener(type, queuePreferenceSave, type === "toggle");
  window.addEventListener("pagehide", savePagePreferences);
  window.addEventListener("beforeunload", savePagePreferences);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") savePagePreferences(); });
  window.KlineAppReady = true;
  initialize();
})();
