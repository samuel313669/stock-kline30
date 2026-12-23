(() => {
  "use strict";
  const TIMES = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"];
  const PERIODS = { "5": "5分钟", "15": "15分钟", "30": "30分钟", "60": "60分钟", "120": "120分钟", day: "日线", week: "周线", month: "月线", cycle: "涨跌段" };
  const BASE_PERIODS = Object.fromEntries(Object.entries(PERIODS).filter(([key]) => key !== "cycle"));
  const CYCLE_BASES = { close: "相邻收盘涨跌", body: "本根收盘与开盘", low: "相邻最低价涨跌", high: "相邻最高价涨跌", open: "相邻开盘价涨跌" };
  let cycleBasePeriod = "30", cycleBasis = "close", priceScale = "linear";
  const MAX_DAILY_HISTORY = 3840;
  const PLAYBACK_SPEED_KEY = "kline30.playback-speed.v1";
  const PLAYBACK_SPEEDS = [0.5, 1, 2, 4, 8];
  let playbackSpeed = 1;
  try {
    const savedSpeed = Number(localStorage.getItem(PLAYBACK_SPEED_KEY));
    if (PLAYBACK_SPEEDS.includes(savedSpeed)) playbackSpeed = savedSpeed;
  } catch { /* Keep the standard playback speed when storage is unavailable. */ }
  function timesForPeriod(period) {
    if (period === "cycle") return timesForPeriod(cycleBasePeriod);
    if (["day", "week", "month"].includes(period)) return ["15:00"];
    const minutes = Number(period), ends = [];
    for (const start of [570, 780]) for (let end = start + minutes; end <= start + 120; end += minutes) ends.push(`${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`);
    return ends;
  }
  const SLOT_PHASES = { "10:00": "开盘", "10:30": "延续", "11:00": "上午", "11:30": "午前", "13:30": "午后", "14:00": "中段", "14:30": "尾段", "15:00": "收盘" };
  function slotRange(time, period = timeframe) {
    if (["day", "week", "month"].includes(period)) return "全天";
    const minutes = period === "cycle" ? Number(cycleBasePeriod) : Number(period);
    const [hour, minute] = time.split(":").map(Number), start = hour * 60 + minute - minutes;
    return `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}–${time}`;
  }
  function heatTone(value, maxAbs = 0) {
    if (!Number.isFinite(value) || Math.abs(value) < 0.005) return "heat-flat";
    const ratio = maxAbs > 0 ? Math.abs(value) / maxAbs : 1;
    const level = ratio >= .7 ? 3 : ratio >= .35 ? 2 : 1;
    return `${value > 0 ? "heat-up" : "heat-down"}-${level}`;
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
  const isIndustrySyntheticKey = key => typeof key === "string" && /^index-industry-(equal|median)-[XT]\d+$/.test(key);
  const isCustomSyntheticKey = key => typeof key === "string" && /^index-custom-equal-bank-(resonance|opposite|remainder)$/.test(key);
  const isSyntheticKey = key => isIndustrySyntheticKey(key) || isCustomSyntheticKey(key);
  const isIndexKey = key => isSyntheticKey(key) || typeof key === "string" && /^index-(sh|sz|bj)-\d{6}$/.test(key);
  const stockCacheKey = (key = activeKey, mode = adjustment, period = timeframe, cycleState = null) => key + ":" + (isIndexKey(key) ? "none" : mode) + ":" + (period === "cycle" ? `cycle-${cycleState?.cycleBasePeriod || cycleBasePeriod}-${cycleState?.cycleBasis || cycleBasis}` : period) + (isIndustrySyntheticKey(key) ? ":" + industryBaselineDate : "");
  const instrumentPath = key => (isIndexKey(key) ? isCustomSyntheticKey(key) || !isIndustrySyntheticKey(key) && ["行业", "行业（旧版）"].includes(instrumentForKey(key)?.category) ? "/api/industry-indices/" : "/api/board-indices/" : "/api/stocks/") + encodeURIComponent(key);
  const cycleDescriptor = () => app.querySelector(".stock-view")?.stockData?.cycleContext;
  function cycleQuery(period, context = null) {
    if (period !== "cycle") return "";
    const cycle = context || { basePeriod: cycleBasePeriod, basis: cycleBasis };
    return "&" + new URLSearchParams({ basePeriod: cycle.basePeriod, basis: cycle.basis, ...(cycle.adjust ? { referenceAdjust: cycle.adjust } : {}),
      ...(cycle.reference ? { reference: cycle.reference } : {}), ...(cycle.signature ? { cycleSignature: cycle.signature } : {}) });
  }
  const MARKET_INDEX_CATEGORIES = ["主要指数", "沪市指数", "深市指数", "北证指数"];
  const isIndexCategory = kind => ["marketIndices", "industryIndices", "conceptIndices", "customIndices"].includes(kind);
  const DEFAULT_WINDOW_DAYS = 60;
  const dateFormatter = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
  const TODAY = dateFormatter.format(new Date());
  const YEAR = TODAY.slice(0, 4);
  let pageTitle = document.title;
  function syncTopCandleMetrics() {
    const root = document.getElementById("top-candle-metrics");
    const card = document.querySelector("#app > .stock-view");
    const metrics = ["chart", "trading"].includes(document.body.dataset.workspaceView) ? card?.querySelector(".candle-metrics") : null;
    root.hidden = !metrics;
    root.dataset.candleAt = metrics?.dataset.candleAt || "";
    root.title = metrics ? card.stockData.name + " · " + metrics.title : "";
    root.querySelector("[data-top-candle-stock]").textContent = metrics ? card.stockData.name : "";
    root.querySelector("[data-top-candle-at]").textContent = metrics?.dataset.candleAt || "—";
    for (const key of ["close", "amplitude"]) {
      const source = metrics?.querySelector(`[data-candle-metric="${key}"]`);
      const node = root.querySelector(`[data-top-candle-metric="${key}"]`);
      node.textContent = source?.textContent || "—";
      node.className = source?.className || "flat";
    }
    if (!metrics) return null;
    return { name: card.stockData.name, summary: "涨跌幅 " + root.querySelector('[data-top-candle-metric="close"]').textContent
      + " · 振幅 " + root.querySelector('[data-top-candle-metric="amplitude"]').textContent
      + " · " + (metrics.dataset.candleAt || "无可见K线") };
  }
  function setPageTitle(title = pageTitle) {
    pageTitle = title;
    const candle = syncTopCandleMetrics();
    const base = candle && pageTitle.startsWith(candle.name + " · ") ? pageTitle.slice(candle.name.length + 3) : pageTitle;
    const value = (candle ? candle.name + " · " + candle.summary + " · " : "") + base + " · " + dateFormatter.format(new Date());
    if (document.title !== value) document.title = value;
  }
  setPageTitle();
  window.setInterval(() => setPageTitle(), 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) setPageTitle(); });
  const app = document.getElementById("app");
  const chartFullscreenRoot = document.getElementById("chart-fullscreen-root");
  const fullscreenToolbar = chartFullscreenRoot.querySelector(".chart-fullscreen-toolbar");
  const stockNavigation = document.getElementById("stock-navigation");
  const stockNavigationHome = document.createComment("stock-navigation-home"); stockNavigation.before(stockNavigationHome);
  const isChartFullscreen = () => document.fullscreenElement === chartFullscreenRoot;
  let fullscreenNavigationOpen = false, chartWasFullscreen = false, fullscreenOrigin = null, fullscreenChanging = false;
  const stockList = document.getElementById("stock-list");
  const search = document.getElementById("stock-search");
  const stockSearchTitle = search.title;
  let globalStockSearch = null;
  let researchBasket = null;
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
  let listBreadthScope = { codes: [], label: "当前列表" }, listBreadthScopeKey = "", listBreadthScopeRevision = 0;
  const listWindowColors = ["#f5f5f5", "#ffd000", "#da48d6", "#23dc87", "#ff4d4f", "#2997ff", "#ff9f43", "#80dfdd"];
  const isIndustryThresholdPane = kind => ["industryChange", "industryAmplitude"].includes(kind);
  const isPriceStatsPane = kind => ["listChange", "listAmplitude", "industryPriceChange"].includes(kind);
  const isChangeStatsPane = kind => ["listChange", "industryPriceChange"].includes(kind);
  const isListBreadthPane = kind => kind.startsWith("list") || kind === "industryPriceChange";
  const listThresholdLabel = (stats, key) => `${stats.metric === "change" ? "涨跌幅" : "振幅"} ${key === "greater" ? ">" : "<"} ${stats[stats.metric][key]}%`;
  let stockMarketCounts = {};
  let marketIndices = [], industryIndices = [], conceptIndices = [], customIndices = [], industryIndicesState = "idle", industryIndicesError = "", industryIndicesVersion = 0;
  let industryIndexType = "original", industryBaselineDate = "", industryCalendar = [], industryCalendarSource = "", industryBaselineError = "";
  let industryDefaultBaselineDate = "";
  const industryTasks = new Map();
  const instrumentForKey = key => stocks.find(stock => stock.key === key) || marketIndices.find(index => index.key === key) || industryIndices.find(index => index.key === key) || conceptIndices.find(index => index.key === key) || customIndices.find(index => index.key === key);
  let indexCatalog = [];
  const searchInstruments = () => [...new Map([...stocks, ...indexCatalog].map(stock => [stock.key, stock])).values()];
  const favoriteInstruments = () => [...stocks, ...marketIndices, ...industryIndices, ...conceptIndices, ...customIndices];
  const instrumentTypeLabel = stock => !isIndexKey(stock.key) ? "股票" : stock.synthetic
    ? (isCustomSyntheticKey(stock.key) ? "自定义等权指数" : "合成行业指数 · " + ({ equal: "等权", median: "中位数" })[stock.calculationMethod])
    : (MARKET_INDEX_CATEGORIES.includes(stock.category) ? "大盘指数" : stock.category === "概念" ? "概念指数" : "行业指数") + " · 原始";
  const hasFavoriteIndices = () => favoriteStore.groups.some(group => [...group.members].some(isIndexKey));
  const indexListForCategory = kind => kind === "marketIndices" ? marketIndices : kind === "conceptIndices" ? conceptIndices : kind === "customIndices" ? customIndices : industryIndices.filter(index => industryIndexType === "original" ? !index.synthetic : index.calculationMethod === industryIndexType);
  const instrumentLabel = stock => isIndexKey(stock?.key) ? stock.category === "概念" ? "概念指数" : stock.category === "自定义" ? "自定义指数" : MARKET_INDEX_CATEGORIES.includes(stock.category) ? "大盘指数" : "行业指数" : "股票";
  let activeKey = null;
  let loading = false;
  let page = 0, savedListPage = null;
  let market = "all";
  let adjustment = "qfq";
  let selectionVersion = 0;
  let displayedSelection = null;
  const stockLoadToast = document.createElement("aside"); stockLoadToast.className = "stock-load-toast"; stockLoadToast.hidden = true;
  stockLoadToast.setAttribute("aria-live", "polite"); chartFullscreenRoot.append(stockLoadToast);
  let activeView = ["chart", "statistics", "trading", "comparison", "quotes"].includes(window.__kline30DefaultView) ? window.__kline30DefaultView : "statistics";
  let quoteTable = null, savedQuoteState = null, quoteReturn = null, quoteEntryPending = false, quoteOpenVersion = 0;
  let stockComparison = null;
  let comparisonFilter = null, savedComparisonFilter = null;
  let comparisonStockKey = null;
  let comparisonSelectionCleared = false;
  let comparisonBaselineDate = "";
  let comparisonCurve = { mode: "cumulative", lookback: 20 };
  const validComparisonCurve = value => value && ["cumulative", "rolling"].includes(value.mode)
    && Number.isInteger(value.lookback) && value.lookback >= 1 && value.lookback <= 3840;
  let savedComparisonStats = null;
  const comparisonBaselineValue = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value ? value : "";
  const comparisonAddedStocks = new Set();
  let emptyComparisonListCleared = "";
  const LIST_ADDITIONS_KEY = "kline30.list-additions.v1";
  const listAdditions = new Map();
  let listAdditionsAvailable = true;
  try {
    const saved = JSON.parse(localStorage.getItem(LIST_ADDITIONS_KEY));
    if (saved?.version === 1 && saved.lists && typeof saved.lists === "object") {
      for (const [id, keys] of Object.entries(saved.lists)) {
        if (Array.isArray(keys)) listAdditions.set(id, new Set(keys.filter(key => typeof key === "string" && (/^\d{6}$/.test(key) || isIndexKey(key)))));
      }
    }
  } catch { listAdditionsAvailable = false; }
  const isChartView = () => activeView === "chart" || activeView === "trading";
  let tradingSystem = null;
  let tradingChartExpanded = false, subPaneExpanded = false, mainPaneHeight = null, comparisonPlotHeight = null;
  const MIN_MAIN_PANE_HEIGHT = 160, MAX_MAIN_PANE_HEIGHT = 1400;
  let activeToolTab = "primary", lastOverlayToolTab = "primary", lastStyleToolTab = "colors";
  const v3GroupForToolTab = tab => tab === "information" ? "research" : ["colors", "backgrounds"].includes(tab) ? "style" : "overlay";
  let marketStatistics = null;
  let indicatorStatistics = null;
  let maBullStatistics = null;
  let chartStatisticsMarkers = null;
  let stockEventMarkers = null;
  let customTimeMarkers = null;
  let chartMarkers = null;
  let statisticsTab = "slots";
  try {
    const savedStatTab = localStorage.getItem("kline30.statistics-tab.v1");
    if (["slots", "indicators", "segments", "ma-bull"].includes(savedStatTab)) statisticsTab = savedStatTab;
  } catch { }
  let referenceMarkers = new Map();
  const indicators = window.KlineIndicators;
  const gapLimitOptions = indicators.gapLimits.map(limit => `<option value="${limit}">${limit ? "最近" + limit + "个" : "全部"}</option>`).join("");
  const indicatorParameters = window.KlineIndicatorParameters;
  if (!window.KlineIndustryBreadth?.create) throw new Error("行业占比脚本未加载，请重启本机行情服务后重新加载页面。");
  const INDICATORS_KEY = "kline30.chart-indicators.v3";
  let chartSettings = indicators.normalizeSettings(indicators.defaults());
  let chartSettingsLoadError = "";
  for (const key of [INDICATORS_KEY, "kline30.chart-indicators.v2", "kline30.chart-indicators.v1"]) {
    try {
      const savedIndicators = JSON.parse(localStorage.getItem(key));
      if (!savedIndicators) continue;
      chartSettings = indicators.activateSubPane(indicators.normalizeSettings(savedIndicators));
      if (key !== INDICATORS_KEY || savedIndicators.colorMode !== chartSettings.colorMode
        || savedIndicators.extremaColorComparison !== chartSettings.extremaColorComparison
        || savedIndicators.priceVolumeColorPrice !== chartSettings.priceVolumeColorPrice
        || savedIndicators.volumePatternColor === undefined
        || savedIndicators.amplitudeChangeColor === undefined
        || savedIndicators.engulfingComparison !== chartSettings.engulfingComparison
        || savedIndicators.stageShockColor === undefined
        || JSON.stringify(savedIndicators.candlePatternColor) !== JSON.stringify(chartSettings.candlePatternColor)
        || JSON.stringify(savedIndicators.priceLevels) !== JSON.stringify(chartSettings.priceLevels)) try { localStorage.setItem(INDICATORS_KEY, JSON.stringify(chartSettings)); } catch { /* Use the migrated settings in memory. */ }
      break;
    } catch (error) { chartSettingsLoadError ||= error.message; /* Try legacy preferences before using the standard chart. */ }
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
  const comparisonHelp = document.getElementById("comparison-help"), comparisonHelpDetails = document.createElement("details");
  comparisonHelpDetails.className = "comparison-help-details";
  comparisonHelpDetails.innerHTML = "<summary>对比图使用说明</summary>";
  comparisonHelpDetails.append(...comparisonHelp.children);
  comparisonHelp.append(comparisonHelpDetails);
  document.getElementById("workbench-navigation").append(viewSwitch);
  document.getElementById("workbench-actions").append(layoutControls, headerUtilities);
  layoutControlsHome.hidden = true;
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
    if (globalStockSearch?.isOpen && origin?.closest?.("#global-stock-search")) return false;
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
    document.getElementById("workbench-navigation").append(viewSwitch);
    document.getElementById("workbench-actions").append(layoutControls, headerUtilities);
    headerUtilities.open = window.innerWidth > 760;
    const hasPeriodToolbar = activeView === "comparison"
      ? Boolean(document.querySelector(".comparison-range-toolbar .comparison-period-options"))
      : Boolean(app.querySelector(".stock-view .range-toolbar"));
    layoutControlsHome.hidden = !((isChartView() || activeView === "comparison") && !hasPeriodToolbar);
    document.getElementById("fallback-period-label").hidden = !isChartView() && activeView !== "comparison";
    syncCycleControls();
  }
  function selectToolTab(tab, focus = false) {
    activeToolTab = ["subIndicators", "colors", "backgrounds"].includes(tab) && isChartView() ? tab
      : (["references", "information"].includes(tab) && (isChartView() || activeView === "comparison")) ? tab : "primary";
    if (["primary", "subIndicators", "references"].includes(activeToolTab)) lastOverlayToolTab = activeToolTab;
    else if (["colors", "backgrounds"].includes(activeToolTab)) lastStyleToolTab = activeToolTab;
    const v3Group = v3GroupForToolTab(activeToolTab);
    document.getElementById("chart-tools").dataset.v3Group = v3Group;
    document.getElementById("primary-tools").hidden = activeToolTab !== "primary";
    document.getElementById("chart-background-tools").hidden = activeToolTab !== "backgrounds";
    document.getElementById("candle-color-tools").hidden = activeToolTab !== "colors";
    document.getElementById("sub-indicator-tools").hidden = activeToolTab !== "subIndicators";
    document.getElementById("chart-reference-markers").hidden = activeToolTab !== "references";
    document.getElementById("chart-information").hidden = activeToolTab !== "information";
    if (activeView === "comparison" && activeToolTab === "information") stockComparison?.syncInformation();
    for (const button of document.querySelectorAll("[data-v3-tool-group]")) {
      const selected = button.dataset.v3ToolGroup === v3Group;
      button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1;
    }
    for (const button of document.querySelectorAll("[data-tool-tab]")) {
      const selected = button.dataset.toolTab === activeToolTab;
      button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1;
      button.dataset.v3Hidden = activeView === "chart" ? String(button.dataset.v3Parent !== v3Group) : "false";
    }
    const toolTabsBar = document.querySelector(".tool-tabs");
    if (toolTabsBar) {
      const visibleCount = activeView === "chart"
        ? document.querySelectorAll('[data-tool-tab]:not([hidden]):not([data-v3-hidden="true"])').length
        : document.querySelectorAll("[data-tool-tab]:not([hidden])").length;
      toolTabsBar.hidden = (activeView === "chart" && v3Group === "research") || visibleCount < 2;
    }
    const status = document.querySelector("#chart-setting-panels .indicator-status");
    const statusMount = document.querySelector(activeToolTab === "subIndicators" ? ".sub-indicator-status" : ".main-indicator-status");
    if (status && statusMount) statusMount.append(status);
    for (const button of document.querySelectorAll('#chart-setting-panels .indicator-strip [aria-pressed="true"]')) revealIndicatorButton(button);
    if (focus) {
      const tabButton = document.querySelector(`[data-tool-tab="${activeToolTab}"]`);
      tabButton?.focus({ preventScroll: true });
      if (document.activeElement !== tabButton) {
        document.querySelector(`[data-v3-tool-group="${v3Group}"]`)?.focus({ preventScroll: true });
      }
    }
  }
  document.querySelector(".v3-tool-groups")?.addEventListener("click", event => {
    const button = event.target.closest("[data-v3-tool-group]");
    if (!button) return;
    const group = button.dataset.v3ToolGroup;
    selectToolTab(group === "research" ? "information" : group === "style" ? lastStyleToolTab : lastOverlayToolTab);
  });
  document.querySelector(".v3-tool-groups")?.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const groups = [...document.querySelectorAll("[data-v3-tool-group]")].map(b => b.dataset.v3ToolGroup);
    const activeGroup = v3GroupForToolTab(activeToolTab);
    const nextIdx = event.key === "Home" ? 0 : event.key === "End" ? groups.length - 1
      : (groups.indexOf(activeGroup) + (event.key === "ArrowLeft" ? -1 : 1) + groups.length) % groups.length;
    const nextGroup = groups[nextIdx];
    selectToolTab(nextGroup === "research" ? "information" : nextGroup === "style" ? lastStyleToolTab : lastOverlayToolTab);
    document.querySelector(`[data-v3-tool-group="${nextGroup}"]`)?.focus({ preventScroll: true });
  });
  document.querySelector(".tool-tabs").addEventListener("click", event => {
    const button = event.target.closest("[data-tool-tab]"); if (button) selectToolTab(button.dataset.toolTab);
  });
  document.querySelector(".tool-tabs").addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...document.querySelectorAll("[data-tool-tab]")].filter(button => !button.hidden && !button.disabled).map(button => button.dataset.toolTab);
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
    const synthetic = isSyntheticKey(activeKey) || activeView === "comparison" && comparisonCandidates().stocks.some(stock => isSyntheticKey(stock.key));
    for (const option of fallbackPeriod.options) option.disabled = synthetic && /^\d+$/.test(option.value);
    for (const button of document.querySelectorAll("[data-period], [data-comparison-period]")) {
      const disabled = synthetic && /^\d+$/.test(button.dataset.period || button.dataset.comparisonPeriod);
      button.disabled = disabled;
      if (disabled) button.title = "行业合成指数以已收盘日线计算，不支持分钟周期。";
    }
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
  function changeTimeframe(next, { keepNavigationOpen = false } = {}) {
    if ((isSyntheticKey(activeKey) || activeView === "comparison" && comparisonCandidates().stocks.some(stock => isSyntheticKey(stock.key))) && /^\d+$/.test(next)) return;
    if (!Object.hasOwn(BASE_PERIODS, next) || next === selectedBasePeriod() || !activeKey) return;
    if (timeframe === "cycle") {
      cycleBasePeriod = next; timeSelections.delete("cycle"); selected = selectionForPeriod("cycle"); syncCycleControls();
    } else setTimeframe(next);
    renderChartSettings(false);
    chartStatisticsMarkers?.contextChanged();
    return selectStock(activeKey, false, activeView !== "comparison", true, { keepNavigationOpen });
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
    const globalModal = narrowLayout && globalStockSearch?.isOpen;
    const visible = isChartFullscreen() ? { left: fullscreenNavigationOpen, right: false }
      : globalModal ? { left: false, right: false } : narrowLayout ? { left: mobileSidebar === "left", right: mobileSidebar === "right" } : sidebarVisibility;
    document.getElementById("global-stock-search").setAttribute("aria-modal", String(Boolean(globalModal)));
    document.getElementById("toggle-global-search").setAttribute("aria-expanded", String(Boolean(globalStockSearch?.isOpen)));
    stockSearchWindow.cancelDrag();
    document.getElementById("stock-navigation").hidden = !visible.left;
    stockSearchWindow.sync();
    document.getElementById("chart-tools").hidden = !visible.right;
    if (visible.right) for (const button of document.querySelectorAll('#chart-setting-panels .indicator-strip [aria-pressed="true"]')) revealIndicatorButton(button);
    document.querySelector(".layout").classList.toggle("left-hidden", !visible.left);
    document.querySelector(".workspace-grid").classList.toggle("right-hidden", !visible.right);
    document.querySelector(".workspace-content").inert = Boolean(mobileSidebar || globalModal) && !document.fullscreenElement;
    document.getElementById("workbench-header").inert = Boolean(mobileSidebar || globalModal) && !document.fullscreenElement;
    document.body.classList.toggle("sidebar-open", Boolean(mobileSidebar || globalModal));
    document.getElementById("sidebar-backdrop").hidden = !mobileSidebar && !globalModal;
    for (const [side, label] of [["left", "左侧栏"], ["right", "右侧栏"]]) {
      const button = document.getElementById("toggle-" + side + "-sidebar");
      button.setAttribute("aria-pressed", String(visible[side]));
      button.setAttribute("aria-expanded", String(visible[side]));
      button.title = (visible[side] ? "隐藏" : "显示") + label + (side === "left" ? "（/ 聚焦搜索，Alt+Q 开关）" : "（Alt+O）");
      button.setAttribute("aria-keyshortcuts", side === "left" ? "/ Alt+Q" : "Alt+O");
      const panel = document.getElementById(side === "left" ? "stock-navigation" : "chart-tools");
      if (isChartFullscreen() && side === "left" && visible.left) { panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "false"); }
      else if (narrowLayout && visible[side]) { panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "true"); }
      else { panel.removeAttribute("role"); panel.removeAttribute("aria-modal"); }
    }
    app.querySelector(".stock-view")?.syncVisibility?.();
    syncFullscreenToolbar();
  }
  function closeMobileSidebar(restoreFocus = true) {
    const side = mobileSidebar;
    if (!side) return;
    mobileSidebar = null;
    renderLayout();
    if (restoreFocus) document.getElementById("toggle-" + side + "-sidebar").focus({ preventScroll: true });
  }
  function closeStockNavigation() {
    if (isChartFullscreen()) {
      fullscreenNavigationOpen = false; renderLayout();
      fullscreenToolbar.querySelector("[data-fullscreen-select]").focus({ preventScroll: true });
      return;
    }
    if (narrowLayout) { if (mobileSidebar === "left") closeMobileSidebar(); return; }
    if (!sidebarVisibility.left) return;
    toggleSidebar("left");
    document.getElementById("toggle-left-sidebar").focus({ preventScroll: true });
  }
  function openMobileSidebar(side, focus = true) {
    researchBasket?.close();
    mobileSidebar = side;
    renderLayout();
    if (focus) document.querySelector(`[data-close-sidebar="${side}"]`).focus({ preventScroll: true });
  }
  function toggleSidebar(side, focusSearch = false) {
    if (isChartFullscreen() && side === "left") {
      fullscreenNavigationOpen = !fullscreenNavigationOpen; renderLayout();
      if (fullscreenNavigationOpen) {
        stockSearchWindow.bringToFront();
        if (focusSearch) { search.focus({ preventScroll: true }); search.select(); }
        else stockNavigation.querySelector('[data-close-sidebar="left"]').focus({ preventScroll: true });
      } else fullscreenToolbar.querySelector("[data-fullscreen-select]").focus({ preventScroll: true });
      return;
    }
    if (document.fullscreenElement) {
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
  document.getElementById("sidebar-backdrop").addEventListener("click", () => {
    if (globalStockSearch?.isOpen) globalStockSearch.close(); else closeMobileSidebar();
  });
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
  const stockSearchWindow = window.createStockSearchWindow({ root: document.getElementById("stock-navigation") });
  function syncFullscreenToolbar() {
    const full = isChartFullscreen(); fullscreenToolbar.hidden = !full;
    const metrics = document.getElementById("top-candle-metrics");
    const metricsParent = full ? fullscreenToolbar : document.getElementById("workbench-header");
    if (metrics.parentElement !== metricsParent) metricsParent.append(metrics);
    const stock = app.querySelector(".stock-view")?.stockData;
    fullscreenToolbar.querySelector("[data-fullscreen-stock]").textContent = stock ? stock.name + " · " + stock.code : "正在加载行情";
    fullscreenToolbar.querySelector("[data-fullscreen-select]").setAttribute("aria-expanded", String(full && fullscreenNavigationOpen));
  }
  async function toggleChartFullscreen(button = null) {
    if (fullscreenChanging || typeof chartFullscreenRoot.requestFullscreen !== "function") return;
    if (!isChartFullscreen() && app.getAttribute("aria-busy") === "true") return;
    fullscreenChanging = true;
    try {
      if (isChartFullscreen()) await document.exitFullscreen();
      else { fullscreenOrigin = document.activeElement; await chartFullscreenRoot.requestFullscreen(); }
    } catch { if (button) button.title = "浏览器暂未允许全屏，可收起侧栏扩大图表。"; }
    finally { fullscreenChanging = false; }
  }
  document.addEventListener("fullscreenchange", () => {
    const full = isChartFullscreen();
    if (full !== chartWasFullscreen) {
      chartWasFullscreen = full; fullscreenNavigationOpen = false;
      stockSearchWindow.cancelDrag();
      if (full) { stockSearchWindow.setTemporaryFloating(true); chartFullscreenRoot.append(stockNavigation); }
      else { stockNavigationHome.after(stockNavigation); stockSearchWindow.setTemporaryFloating(false); }
      renderLayout();
      // Search and dialogs own their focus, including an unfinished native IME composition.
      if (!globalStockSearch?.isOpen && !document.querySelector("dialog[open]")) {
        if (full) focusChart();
        else if (fullscreenOrigin?.isConnected && !fullscreenOrigin.closest("[hidden], [inert]")) fullscreenOrigin.focus({ preventScroll: true });
        else if (!focusChart()) {
          const heading = app.querySelector(".stock-heading h2");
          if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
        }
      }
    }
    syncFullscreenToolbar();
  });
  fullscreenToolbar.querySelector("[data-fullscreen-previous]").addEventListener("click", () => stepStock(-1));
  fullscreenToolbar.querySelector("[data-fullscreen-next]").addEventListener("click", () => stepStock(1));
  fullscreenToolbar.querySelector("[data-fullscreen-select]").addEventListener("click", () => toggleSidebar("left", true));
  fullscreenToolbar.querySelector("[data-fullscreen-search]").addEventListener("click", () => globalStockSearch.open());
  fullscreenToolbar.querySelector("[data-fullscreen-exit]").addEventListener("click", event => toggleChartFullscreen(event.currentTarget));
  renderLayout();
  let favoriteStorage;
  try { favoriteStorage = localStorage; } catch { /* Favorites can still be managed for this page. */ }
  const favoriteStore = new window.KlineFavoriteGroups.Store(favoriteStorage);
  let favoriteManager = null;
  let favoriteOptionsSignature = "";
  const CATEGORY_NAMES = { all: "全部", favorites: "自选", resonance: "共振分组", industry: "行业", concept: "概念", board: "板块", style: "风格", marketIndices: "大盘指数", industryIndices: "行业指数", conceptIndices: "概念指数", customIndices: "自定义指数" };
  const isOtherCategory = value => typeof value === "string" && !["favorites", "resonance"].includes(value) && Object.hasOwn(CATEGORY_NAMES, value);
  const groupSearch = document.getElementById("group-search");
  const groupSelect = document.getElementById("stock-group");
  let category = "all";
  let otherCategory = "all";
  let groups = { industry: [], concept: [], board: [], style: [] };
  const groupSelections = new Map();
  let groupsState = "loading";
  let groupsError = "";
  let groupWarnings = {};
  let tdxWatchlist = [];
  let favorites = favoriteStore.current.members;
  let favoritesInitialized = favoriteStore.initialized;
  let bankResonance = null, bankResonanceState = "idle", bankResonanceError = "", bankResonanceVersion = 0;
  let bankResonanceGroup = "bank-resonance", bankResonanceTask = null;
  const BANK_RESONANCE_GROUPS = [
    ["bank-resonance", "银行共振"],
    ["bank-opposite", "银行反向"],
    ["bank-remainder", "银行其余"]
  ];
  const OIL_RESONANCE_GROUPS = [
    ["oil-resonance", "石油共振"],
    ["oil-opposite", "石油反向"],
    ["oil-remainder", "石油剩余"]
  ];
  const isOilResonanceGroup = id => OIL_RESONANCE_GROUPS.some(([key]) => key === id);
  const isResonanceGroup = id => isOilResonanceGroup(id) || BANK_RESONANCE_GROUPS.some(([key]) => key === id);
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
      if (["original", "equal", "median"].includes(value.industryIndex?.type)) industryIndexType = value.industryIndex.type;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value.industryIndex?.baselineDate)) industryBaselineDate = value.industryIndex.baselineDate;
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
      if (["chart", "statistics", "trading", "comparison", "quotes"].includes(value.view)) activeView = value.view;
      savedQuoteState = value.quotes;
      if (/^\d{6}$/.test(value.comparisonStock) || isIndexKey(value.comparisonStock)) comparisonStockKey = value.comparisonStock;
      comparisonSelectionCleared = value.comparisonSelectionCleared === true;
      if (comparisonSelectionCleared) comparisonStockKey = null;
      comparisonBaselineDate = comparisonBaselineValue(value.comparisonBaselineDate);
      if (validComparisonCurve(value.comparisonCurve)) comparisonCurve = { ...value.comparisonCurve };
      try { if (value.comparisonStats) savedComparisonStats = window.ComparisonStats.validate(value.comparisonStats); } catch { }
      if (Array.isArray(value.comparisonAddedStocks)) {
        for (const key of value.comparisonAddedStocks) if (typeof key === "string" && (/^\d{6}$/.test(key) || isIndexKey(key))) comparisonAddedStocks.add(key);
      }
      if (value.comparisonFilter !== undefined) {
        try { savedComparisonFilter = window.ComparisonFilter.validate(value.comparisonFilter, TODAY); } catch { /* Invalid saved filtering starts disabled. */ }
      }
      if (typeof value.tradingChartExpanded === "boolean") tradingChartExpanded = value.tradingChartExpanded;
      if (typeof value.subPaneExpanded === "boolean") subPaneExpanded = value.subPaneExpanded;
      if (Number.isInteger(value.mainPaneHeight) && value.mainPaneHeight >= MIN_MAIN_PANE_HEIGHT && value.mainPaneHeight <= MAX_MAIN_PANE_HEIGHT) mainPaneHeight = value.mainPaneHeight;
      if (Number.isInteger(value.comparisonPlotHeight) && value.comparisonPlotHeight >= 300 && value.comparisonPlotHeight <= 1400) comparisonPlotHeight = value.comparisonPlotHeight;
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
          if (!/^(\d{6}|index-(sh|sz|bj)-\d{6}|index-industry-(equal|median)-[XT]\d+|index-custom-equal-bank-(resonance|opposite|remainder)):(qfq|hfq|none):(5|15|30|60|120|day|week|month|cycle-(5|15|30|60|120|day|week|month)-(close|body|low|high|open))(:\d{4}-\d{2}-\d{2})?$/.test(key) || !position || typeof position !== "object") continue;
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
        if (Number.isInteger(filters.favoriteGroup) && filters.favoriteGroup >= 0 && filters.favoriteGroup < 9) {
          favoriteStore.active = filters.favoriteGroup; favorites = favoriteStore.current.members;
        }
        if (Object.hasOwn(CATEGORY_NAMES, filters.category)) category = filters.category;
        otherCategory = isOtherCategory(category) ? category : isOtherCategory(filters.otherCategory) ? filters.otherCategory : "all";
        if (isResonanceGroup(filters.resonanceGroup)) bankResonanceGroup = filters.resonanceGroup;
        if (["all", "sh", "sz", "bj"].includes(filters.market)) market = filters.market;
        if (Number.isInteger(filters.listPage) && filters.listPage >= 0) savedListPage = filters.listPage;
        if (typeof filters.listSearch === "string") search.value = filters.listSearch.slice(0, 200);
        if (typeof filters.groupSearch === "string") groupSearch.value = filters.groupSearch.slice(0, 200);
        if (filters.groups && typeof filters.groups === "object") {
          for (const [kind, id] of Object.entries(filters.groups)) if (Object.hasOwn(groups, kind) && typeof id === "string") groupSelections.set(kind, id);
        }
      }
      adjustmentSelect.value = adjustment; fallbackPeriod.value = timeframe; syncCycleControls();
      for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === category));
      for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === market));
      syncNavigationTabs();
    } catch { /* Invalid or unavailable saved settings keep valid defaults. */ }
  }
  function savePagePreferences() {
    if (!preferencesReady) return;
    requestedWindows.set(timeframe, sharedWindowDays);
    const key = stockCacheKey(), state = views.get(key)?.captureState?.();
    if (state) { viewStates.delete(key); viewStates.set(key, state); }
    try {
      localStorage.setItem(PAGE_PREFERENCES_KEY, JSON.stringify({ version: 1, year: YEAR, stock: activeKey, adjustment, period: selectedBasePeriod(), cycleEnabled: timeframe === "cycle", view: activeView,
        quotes: quoteTable?.capture() || savedQuoteState,
        tradingChartExpanded, subPaneExpanded, mainPaneHeight, cycleBasePeriod, cycleBasis, priceScale, industryIndex: { type: industryIndexType, baselineDate: industryBaselineDate },
        comparisonStock: stockComparison ? stockComparison.getHighlighted() : comparisonStockKey,
        comparisonSelectionCleared: stockComparison?.isSelectionCleared() ?? comparisonSelectionCleared,
        comparisonBaselineDate: stockComparison?.getBaselineDate?.() ?? comparisonBaselineDate,
        comparisonCurve: stockComparison?.getComparisonCurve() || comparisonCurve,
        comparisonPlotHeight: stockComparison?.getPlotHeight() ?? comparisonPlotHeight,
        comparisonStats: stockComparison?.getComparisonStats() || savedComparisonStats || window.ComparisonStats.defaults(),
        comparisonAddedStocks: [...comparisonAddedStocks],
        comparisonFilter: comparisonFilter?.capture() || savedComparisonFilter || window.ComparisonFilter.defaults(),
        timeSelections: Object.fromEntries([...timeSelections].map(([period, slots]) => [period, [...slots]])),
        windows: Object.fromEntries(requestedWindows), windowBars: sharedWindowBars, positions: [...viewStates].slice(-100),
        filters: { category, otherCategory, market, listSearch: search.value, listPage: page, groupSearch: groupSearch.value, favoriteGroup: favoriteStore.active, resonanceGroup: bankResonanceGroup, groups: Object.fromEntries(groupSelections) } }));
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
  const { normalizeSearch, matchesSearch } = SearchUtils;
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
  const BODY_CHANGE_COLORS = { upGreater: PRICE_COLORS.up, upLess: AMPLITUDE_COLORS.up,
    downMore: PRICE_COLORS.down, downLess: AMPLITUDE_COLORS.down };
  const BODY_CHANGE_COLOR_LABELS = { upGreater: "实体上涨且值较大（红）", upLess: "实体上涨且值较小（橙）",
    downMore: "实体下跌且跌幅较大（绿）", downLess: "实体下跌且跌幅较小（蓝）" };
  function bodyChangeColorKey(reference) {
    if (!Number.isFinite(reference.bodyChangePct) || !Number.isFinite(reference.changePct)
      || !["greater", "less"].includes(reference.comparison) || reference.bodyChangePct === 0) return null;
    return reference.bodyChangePct > 0 ? reference.comparison === "greater" ? "upGreater" : "upLess"
      : reference.comparison === "less" ? "downMore" : "downLess";
  }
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
    if (reference.kind === "bodyChangeVsChange") return reference.bodyChangePct;
    const current = Object.hasOwn(reference, "comparisonValue") ? reference.comparisonValue : price;
    return reference.value === null || current === null ? null : (current / reference.value - 1) * 100;
  }
  function colorReferenceColor(price, reference) {
    if (reference.kind === "bodyChangeVsChange") {
      const key = bodyChangeColorKey(reference);
      return key ? returnColor(reference.bodyChangePct, key, BODY_CHANGE_COLORS) : "#91a1b8";
    }
    if (reference.kind === "gapContext") return reference.color;
    if (["volumePattern", "amplitudeVsChange", "engulfing", "stageShock", "candlePattern"].includes(reference.kind)) return reference.color;
    if (Object.hasOwn(reference, "fixedColor")) return reference.highlighted ? reference.fixedColor : "#91a1b8";
    if (Object.hasOwn(reference, "stageType") || Object.hasOwn(reference, "maValue")) return reference.highlighted ? returnColor(colorReferenceChange(price, reference)) : "#91a1b8";
    if (Object.hasOwn(reference, "trend")) return !reference.highlighted ? "#91a1b8"
      : returnColor(reference.walkChange, reference.trend, OPENING_TREND_COLORS);
    const change = colorReferenceChange(price, reference);
    return change === null || change === 0 ? "#91a1b8" : returnColor(change);
  }
  function candlePatternRuleLabel() {
    if (indicators.structuralCandleModes[chartSettings.colorMode]) return indicators.candlePatternRule(chartSettings.colorMode, chartSettings.candlePatternColor);
    const p = chartSettings.stageShockColor;
    return chartSettings.colorMode === "stageShock" ? "N=" + p.lookback + "根（含本根） · 振幅≥" + p.threshold + "% · 后续第1—" + p.followBars + "根 · 各周期共用参数。"
      : "包覆口径：" + (chartSettings.engulfingComparison === "body" ? "实体" : "整根") + " · 允许一端相等，至少一端严格超出；仅突出后根。";
  }
  function candlePatternChips() {
    const spec = indicators.candlePatternModes[chartSettings.colorMode];
    return (chartSettings.colorMode === "stageShock" ? [["#f16b73", "观察范围阳线（固定红）"], ["#45c791", "观察范围阴线（固定绿）"]]
      : [[spec.color, spec.label + "命中（固定" + (spec.colorLabel || (spec.bullish ? "红" : "绿")) + "）"]])
      .concat([["#91a1b8", "未命中／行情不足或中断（灰）"]]);
  }
  function candlePatternLabel(reference) {
    const number = value => Number.isFinite(value) ? value.toFixed(4) : "—";
    if (reference.kind === "candlePattern") {
      const spec = indicators.structuralCandleModes[reference.mode];
      return reference.label + " · " + reference.lookback + "根区间 " + (reference.start || "历史不足") + " → " + reference.end
        + " · 首根实体中点 " + number(reference.midpoint) + " · 首根最高／最低 " + number(reference.firstHigh) + "／" + number(reference.firstLow)
        + reference.candles.map((b, i) => " · 第" + (i + 1) + "根 开／高／低／收 " + [b.o, b.h, b.l, b.c].map(number).join("／")
          + "；实体/振幅 " + number(b.bodyPct) + "%；实体/首根 " + number(b.smallBodyPct) + "%"
          + "；上影 " + number(b.upperPct) + "%；下影 " + number(b.lowerPct) + "%；收盘距" + (spec.bullish === false ? "最低 " : "最高 ") + number(b.closeExtremePct) + "%").join("")
        + (reference.highlighted ? " · 命中（固定" + spec.colorLabel + "色）" : " · 未命中（灰色）：" + reference.reason);
    }
    if (reference.kind === "engulfing") {
      const range = values => values ? values.map(number).join("—") : "—";
      return reference.label + " · " + (reference.comparison === "body" ? "实体" : "整根") + "口径"
        + " · 前根 " + (reference.previousDate ? reference.previousDate + " " + reference.previousTime : "—")
        + " · 前根范围 " + range(reference.previousRange) + " · 本根范围 " + range(reference.currentRange)
        + (reference.highlighted ? " · 命中（固定" + (reference.color === "#f16b73" ? "红" : "绿") + "色）" : " · 未命中（灰色） · " + reference.reason);
    }
    const trigger = reference.trigger;
    return "阶段剧振后续 · N=" + reference.lookback + " · 阈值≥" + reference.threshold + "% · M=" + reference.followBars
      + " · 当前区间 " + (reference.start || "历史不足") + " → " + reference.end
      + " · 首根前收 " + number(reference.baseline) + " · 当前振幅 " + number(reference.amplitudePct) + "%"
      + (reference.triggered ? " · 本根达标（仅延长其后范围）" : " · 本根未触发" + (reference.reason ? "：" + reference.reason : ""))
      + (trigger ? " · 最近先前触发柱 " + trigger.date + " " + trigger.time + " · 触发区间 " + trigger.start + " → " + trigger.end
        + " · 触发首根前收 " + number(trigger.baseline) + " · 触发振幅 " + number(trigger.amplitudePct) + "%"
        + " · 后续第" + reference.distance + "/" + reference.followBars + "根"
        + (reference.highlighted ? reference.color === "#f16b73" ? " · 阳线固定红色" : " · 阴线固定绿色" : " · 平盘灰色")
        : " · 不在先前触发的观察范围（灰色）");
  }
  function stageComparisonLabel(reference, period) {
    const change = colorReferenceChange(null, reference);
    return (reference.stageLength === null ? "数据无效（灰色）" : "实际比较" + reference.stageLength + indicators.recordUnit(period)
      + (reference.stageLength === reference.stageRange.max ? "（范围封顶）" : reference.stageLimited ? "（已加载连续历史）" : "")
      + (reference.highlighted ? " · 命中" : " · 未命中（灰色）"))
      + " · 开收涨跌幅 " + (change === null ? "缺失" : signed(change) + "%");
  }
  function extremaColorLabel(reference, period) {
    const describe = (name, record, unit) => name + "范围" + record.range.min + "—" + record.range.max + unit
      + " · " + (record.length === null ? "数据无效" : "实际验证" + record.length + unit
        + (record.length === record.range.max ? "（范围封顶）" : record.limited ? "（已加载连续历史）" : ""))
      + " · " + name + (record.hit ? "达标" : "未达标");
    return reference.label + " · " + reference.comparisonLabel + " · " + describe("价格", reference.priceRecord, indicators.recordUnit(period))
      + (reference.volumeRecord ? " · " + describe("量能", reference.volumeRecord, "根当前周期K线") : "")
      + (reference.highlighted ? " · 命中（固定" + (reference.fixedColor === "#45c791" ? "绿" : "红") + "色）" : " · 未命中（灰色）");
  }
  function priceLevelColorLabel(reference) {
    const price = value => Number.isFinite(value) ? value.toFixed(2) : "—";
    return reference.label + " · 上一根参考时点 " + (reference.referenceDate
      ? reference.referenceDate + " " + reference.referenceTime : "—")
      + " · " + indicators.priceLevelTypes[reference.level].label + " " + price(reference.value)
      + " · 本根收盘 " + price(reference.comparisonValue)
      + " · " + indicators.priceLevelSummary(reference)
      + (reference.reason ? " · " + reference.reason + "（灰色）" : reference.highlighted
        ? " · 命中（固定" + (reference.fixedColor === "#45c791" ? "绿" : "红") + "色）" : " · 未命中（灰色）");
  }
  function amplitudeChangeRuleLabel() {
    const p = chartSettings.amplitudeChangeColor;
    return "振幅 > 绝对涨跌幅 · N=" + indicators.amplitudeChangePeriod(chartSettings, timeframe)
      + "（" + indicators.periodUnit(timeframe) + "，含本根） · 位置L=" + p.positionPeriod
      + "根（含本根），低位≤" + p.lowThreshold + "%、高位≥" + p.highThreshold + "%。";
  }
  function amplitudeChangeLabel(reference, periodStarts = {}) {
    const pct = value => Number.isFinite(value) ? value.toFixed(4) + "%" : "—";
    return "振幅大于涨幅 · N=" + reference.lookback + " · 实际比较区间 " + (periodStarts[reference.startDate] || reference.start || "历史不足") + " → " + reference.end
      + " · 首根前收 " + (reference.baseline === null ? "—" : reference.baseline.toFixed(4))
      + " · 振幅 " + pct(reference.amplitudePct) + " · 涨跌幅 " + (reference.changePct > 0 ? "+" : "") + pct(reference.changePct)
      + " · 绝对涨跌幅 " + pct(reference.absoluteChangePct)
      + " · 原值比较 " + ({ greater: ">", equal: "=", less: "<", missing: "缺失" }[reference.comparison])
      + " · 位置L=" + reference.positionPeriod + " " + pct(reference.position) + " · " + reference.outcome;
  }
  function amplitudeChangeChips() {
    return chartSettings.amplitudeChangeColor.selected.map(key => key === "low" ? ["#f16b73", "低位命中（固定红色）"] : ["#45c791", "高位命中（固定绿色）"])
      .concat([["#91a1b8", chartSettings.amplitudeChangeColor.selected.length ? "中间位置／未命中／未勾选／缺数据" : "未勾选低位、高位，全部灰色"]]);
  }
  function volumePatternRuleLabel() {
    const p = chartSettings.volumePatternColor;
    return "位置" + p.positionPeriod + "根（含本根）：低位≤" + p.lowThreshold + "%、高位≥" + p.highThreshold
      + "%；此前" + p.volumePeriod + "根均量（不含本根）：放量≥" + p.expansionRatio + "倍、缩量≤" + p.contractionRatio
      + "倍；长影线≥实体" + p.shadowBodyRatio + "倍且占振幅≥" + p.shadowRangePct + "%、严格长于另一侧；滞跌[-"
      + p.stallDownPct + "%, 0%]、滞涨[0%, " + p.stallUpPct + "%]；长影线 → 滞涨滞跌 → 上涨下跌。";
  }
  function volumePatternLabel(reference) {
    const number = (value, unit = "") => Number.isFinite(value) ? value.toFixed(2) + unit : "—";
    const names = keys => keys.map(key => indicators.volumePatterns[key].label).join("、");
    return "量价形态 · 位置" + reference.positionPeriod + "根（含本根） " + number(reference.position, "%")
      + " · 此前" + reference.volumePeriod + "根均量 " + number(reference.averageVolume)
      + " · 量比 " + number(reference.volumeRatio, "倍") + " · 实体涨跌幅 " + number(reference.bodyChangePct, "%")
      + " · 下／上影占比 " + number(reference.lowerShadowPct, "%") + "／" + number(reference.upperShadowPct, "%")
      + " · 下／上影实体倍数 " + (reference.bodyChangePct === 0 ? "十字星（实体为零）"
        : number(reference.lowerShadowBodyRatio) + "／" + number(reference.upperShadowBodyRatio))
      + " · 全部命中：" + (names(reference.matches) || "无")
      + " · 已选命中：" + (names(reference.selectedMatches) || "无")
      + " · 最终显色：" + (reference.finalPattern ? indicators.volumePatterns[reference.finalPattern].label : "灰色")
      + (reference.reasons.length ? " · " + reference.reasons.join("；") : "")
      + (reference.shadowReason ? " · " + reference.shadowReason : "");
  }
  function volumePatternChips() {
    return chartSettings.volumePatternColor.selected.map(key => {
      const spec = indicators.volumePatterns[key]; return [spec.color, spec.label];
    }).concat([["#91a1b8", chartSettings.volumePatternColor.selected.length ? "未命中／缺数据" : "未选择形态，全部灰色"]]);
  }
  function maColorLabel(reference) {
    const change = colorReferenceChange(null, reference);
    return "均线之上 · MA" + reference.maPeriod + " " + (reference.maValue === null ? "历史不足／均线缺失" : reference.maValue.toFixed(2))
      + (reference.highlighted ? " · 命中" : " · 未命中（灰色）")
      + " · 开收涨跌幅 " + (change === null ? "缺失" : signed(change) + "%");
  }
  function regressionColorLabel(reference) {
    const value = Number.isFinite(reference.regressionValue) ? reference.regressionValue.toFixed(2) : "—";
    const change = colorReferenceChange(null, reference);
    return `回归线 · ${reference.regressionPeriod}根 · ${indicators.regressionColorBasisNames[reference.regressionBasis]} · 回归值 ${value}`
      + (change === null ? " · 历史不足／数据缺失（灰色）" : " · " + (reference.regressionBasis === "slope" ? "较前根" : reference.comparisonLabel + "较回归线") + " " + signed(change) + "%");
  }
  function bodyChangeColorLabel(reference, periodStarts = {}) {
    const value = n => Number.isFinite(n) ? signed(n) + "%" : "—";
    const result = { greater: "实体值较大（下跌时可表示实体跌幅较小）", less: "实体值较小（下跌时可表示实体跌幅较大）",
      equal: "两者相等", missing: "历史不足／必要价格或因子缺失，无法比较" }[reference.comparison];
    const key = bodyChangeColorKey(reference);
    const color = key ? BODY_CHANGE_COLOR_LABELS[key] : reference.comparison === "missing" ? "比较值缺失（灰）"
      : reference.comparison === "equal" ? "两者相等（灰）" : "实体平盘（灰）";
    const start = periodStarts[reference.startDate] || reference.start || "历史不足";
    return `实体涨跌幅 · N=${reference.lookback} · 区间 ${start} — ${reference.end}`
      + ` · 实体涨跌幅 ${value(reference.bodyChangePct)} · 参考涨跌幅 ${value(reference.changePct)}`
      + ` · 差值 ${Number.isFinite(reference.difference) ? signed(reference.difference) + "个百分点" : "—"} · ${result} · 配色：${color}`;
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
      return referenceMarkerLayers(marker).map(layer => ({ date, boardId: layer.source?.boardId, indexName: layer.source?.indexName, sourceType: layer.sourceType, change: layer.source?.change, up: layer.source?.change > 0,
        color: markerSourceColor(layer.source), title: date + " · " + marker.sources.map(markerSourceText).join("；") + " · " + referenceLayerBasis(layer) }));
    });
  }
  function comparisonMarkers(context, highlighted, information) {
    const view = app.querySelector(".stock-view"), stock = view?.stockData;
    if (!stock || stock.key !== context.stockKey || typeof view.getComparisonContext !== "function" || view.getComparisonContext().period !== context.period) return [];
    const dates = new Map(); context.timeline.forEach((at, index) => { const date = context.period === "cycle" ? at : at.slice(0, 10); if (!dates.has(date)) dates.set(date, index); });
    const markers = referenceMarkersForDates(stock, context.period, [...dates.keys()]).map(marker => ({ ...marker, index: dates.get(marker.date),
      kind: marker.sourceType, style: indicators.markerStyleFor(chartSettings, marker.sourceType) }));
    markers.push(...(customTimeMarkers?.getMarkers(highlighted, stock.bars, context) || []).map(marker => ({ ...marker,
      at: marker.targetAt, index: context.timeline.indexOf(marker.targetAt), kind: "customTime", style: "line" })).filter(marker => marker.index >= 0));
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
    if (marker.kind === "customTime") return { tag: "line", attrs: { x1: options.x, x2: options.x,
      y1: options.top, y2: options.bottom, stroke: marker.color, "stroke-width": 1.5, "stroke-dasharray": "5,3" } };
    if (marker.kind === "stockEvent") return indicators.eventShape(marker.style, { ...options,
      x: options.x + (marker.up ? -1 : 1) * Math.min(4, options.slotWidth * .2),
      y: marker.up ? options.bottom - 12 : options.top + 12, size: 6, up: marker.up, color: marker.color });
    if (["index", "industry"].includes(marker.kind)) return indicators.referenceEventShape(marker.style, { ...options,
      boardId: marker.boardId, indexName: marker.indexName, change: marker.change, color: marker.color, up: marker.up, sourceType: marker.kind });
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
    if (!Number.isFinite(value)) return "—";
    if (value >= 1e8) return (value / 1e8).toFixed(2) + "亿";
    if (value >= 1e4) return (value / 1e4).toFixed(2) + "万";
    return Math.round(value).toLocaleString("zh-CN");
  }
  function fmtAmount(value) {
    if (!Number.isFinite(value)) return "—";
    return value >= 1e4 ? fmtVol(value) : value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function recordDepthSwatch(period, types = Object.keys(indicators.recordTypes)) {
    const shownTypes = types.length ? types : Object.keys(indicators.recordTypes);
    return `<i class="record-depth-swatch" aria-hidden="true" style="grid-template-columns:repeat(${shownTypes.length},1fr)">${shownTypes.map(type =>
      `<b style="background:${indicators.recordTypes[type].color};opacity:${indicators.recordOpacity(period)}"></b>`).join("")}</i>`;
  }

  const requestClient = window.KlineRequests.createClient({ base: API_BASE });
  let boardIndicesPayload = null;
  async function prepareIndustryIndices(keys, { signal, refresh = false, baselineDate = industryBaselineDate } = {}) {
    const industryIds = [...new Set(keys.filter(isIndustrySyntheticKey).map(key => "industry:" + key.split("-").at(-1)))].sort();
    if (!industryIds.length) return;
    if (!baselineDate || !industryCalendar.includes(baselineDate)) throw new Error("请应用已收盘交易日作为行业指数基准日期。");
    const taskKey = JSON.stringify([baselineDate, industryIds, refresh]);
    let task = industryTasks.get(taskKey);
    if (!task) {
      task = { id: null };
      industryTasks.set(taskKey, task);
      task.promise = (async () => {
        const status = document.getElementById("industry-task-status"), cancel = document.getElementById("cancel-industry-task");
        try {
          let job = await requestClient.request("/api/indicator-stats/jobs", { method: "POST", body: { consumer: "industry-index", industryIds, baselineDate, refresh } });
          task.id = job.id;
          while (true) {
            status.hidden = false; status.textContent = `${job.phase || "行业指数计算"} · ${job.processed || 0}/${job.total || 0}`;
            cancel.hidden = !["queued", "running"].includes(job.status);
            if (job.status === "complete") return;
            if (["failed", "cancelled"].includes(job.status)) throw new Error(job.error || "行业指数计算已取消。");
            await new Promise(resolve => setTimeout(resolve, 400));
            job = await requestClient.request("/api/indicator-stats/jobs/" + encodeURIComponent(job.id));
          }
        } finally {
          industryTasks.delete(taskKey);
          cancel.hidden = !industryTasks.size;
        }
      })();
    }
    if (!signal) return task.promise;
    if (signal.aborted) throw Object.assign(new Error("已取消行情读取"), { cancelled: true });
    let aborted;
    try {
      await Promise.race([task.promise, new Promise((_, reject) => {
        aborted = () => reject(Object.assign(new Error("已取消行情读取"), { cancelled: true }));
        signal.addEventListener("abort", aborted, { once: true });
      })]);
    } finally { signal.removeEventListener("abort", aborted); }
  }
  async function requestData(path, options = {}) {
    try {
      const url = new URL(path, location.href);
      const key = url.pathname.split("/")[3];
      if (isIndustrySyntheticKey(key)) {
        if (!industryBaselineDate) throw new Error("请先应用有效的统一基准日期。");
        url.searchParams.set("baselineDate", industryBaselineDate);
        path = url.pathname + url.search;
        if (!url.pathname.endsWith("daily-returns")) await prepareIndustryIndices([key], { signal: options.signal, refresh: url.searchParams.get("refresh") === "1" });
      } else if (url.searchParams.get("period") === "cycle" && industryBaselineDate) {
        url.searchParams.set("baselineDate", industryBaselineDate); path = url.pathname + url.search;
      }
      const data = await requestClient.request(path, options);
      if (path === "/api/board-indices") boardIndicesPayload = data;
      if (options.responseKind !== "blob") window.KlineDataStatus?.observe(path, data);
      return data;
    } catch (error) { window.KlineDataStatus?.fail(path, error); throw error; }
  }

  function normalizeData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("行情数据格式不正确。请检查数据文件后重试。");
    return Object.entries(data).map(([key, stock]) => {
      if (!stock || typeof stock.name !== "string" || (typeof stock.code !== "string" && !stock.meta?.synthetic) || !Array.isArray(stock.bars)) {
        throw new Error("股票 " + key + " 的数据格式不正确。");
      }
      const period = stock.meta?.period || "30";
      if (!Object.hasOwn(PERIODS, period)) throw new Error("股票行情周期无效。");
      const periodTimes = timesForPeriod(period);
      const readBars = (values, times) => values.map(b => {
        if (!Array.isArray(b) || b.length < 7 || !/^\d{4}-\d{2}-\d{2}$/.test(b[0]) || !times.includes(b[1]) ||
            !b.slice(2, 6).every(Number.isFinite) || !(Number.isFinite(b[6]) || stock.meta?.synthetic && b[6] === null) || b.slice(2, 6).some(v => v <= 0) || b[6] < 0) {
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
      const forwardReturns = Object.fromEntries(Object.entries(context?.forwardReturns || {}).filter(([date]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= TODAY)
        .map(([date, values]) => [date, Object.fromEntries([1, 3, 5, 10, 20].map(days => {
          const value = values?.[days], targetDate = typeof value?.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.targetDate)
            && value.targetDate > date && value.targetDate <= TODAY ? value.targetDate : null;
          return [days, { days, targetDate, returnPct: targetDate && Number.isFinite(value?.returnPct) ? value.returnPct : null,
            reason: typeof value?.reason === "string" ? value.reason : null }];
        }))]));
      return { key, name: stock.name, code: stock.code || `${stock.meta.industryLevel} · ${stock.meta.memberTotal}只`, bars, meta: stock.meta,
        coverage: stock.coverage || [], calendar: stock.calendar || [],
        cycleContext: stock.cycleContext, cycles: stock.cycles || {},
        baseBars: Array.isArray(stock.baseBars) ? readBars(stock.baseBars, periodTimes).map((bar, i) => ({ ...bar, i, startDate: stock.basePeriodStarts?.[bar.date] || bar.date })) : null,
        dailyBars: Array.isArray(stock.dailyBars) ? readBars(stock.dailyBars, ["15:00"]) : null, periodStarts: stock.periodStarts || {},
        signalContext: { dates: contextDates.filter(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= TODAY), priorFiveReturns, forwardReturns } };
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

  function currentListId() {
    return JSON.stringify([category, category === "favorites" ? favoriteStore.active : category === "resonance" ? bankResonanceGroup : groupSelections.get(category) || "", market,
      category === "industryIndices" ? industryIndexType : ""]);
  }

  function resonanceGroupInfo(id = bankResonanceGroup) {
    const oil = isOilResonanceGroup(id);
    const groups = oil ? bankResonance?.oilGrouping?.groups : bankResonance?.groups;
    if (groups?.[id]) return groups[id];
    const spec = (oil ? OIL_RESONANCE_GROUPS : BANK_RESONANCE_GROUPS).find(([key]) => key === id);
    return spec ? { id: spec[0], name: spec[1], count: 0, codes: [], members: [] } : null;
  }

  function listAdditionStocks() {
    return [...(listAdditions.get(currentListId()) || [])].map(instrumentForKey)
      .filter(stock => stock && (category !== "favorites" || favorites.has(stock.key))
        && (category !== "resonance" || (resonanceGroupInfo()?.codes || []).includes(stock.key)));
  }

  function withListAdditions(rows) {
    const added = listAdditionStocks();
    return added.length ? [...new Map([...rows, ...added].map(stock => [stock.key, stock])).values()] : rows;
  }

  function saveListAdditions() {
    try {
      localStorage.setItem(LIST_ADDITIONS_KEY, JSON.stringify({ version: 1,
        lists: Object.fromEntries([...listAdditions].map(([id, keys]) => [id, [...keys]])) }));
      listAdditionsAvailable = true;
    } catch { listAdditionsAvailable = false; }
  }

  function baseFilteredStocks() {
    if (isIndexCategory(category)) return withListAdditions(indexListForCategory(category).filter(index => index.synthetic || market === "all" || index.exchange === market));
    const group = currentGroup();
    const byKey = new Map(favoriteInstruments().map(stock => [stock.key, stock]));
    const candidates = category === "favorites" ? [...favorites].map(key => byKey.get(key)).filter(Boolean)
      : category === "resonance" ? (resonanceGroupInfo()?.codes || []).map(key => byKey.get(key)).filter(Boolean)
        : stocks;
    return withListAdditions(candidates.filter(stock => (stock.synthetic || market === "all" || stock.exchange === market) && (!group || group.members.has(stock.key))));
  }

  function scopeAllowsActive() {
    if (!activeKey) return false;
    if (category === "favorites") return favorites.has(activeKey);
    if (category === "resonance") return (resonanceGroupInfo()?.codes || []).includes(activeKey);
    if (category === "marketIndices") return marketIndices.some(index => index.key === activeKey);
    if (category === "industryIndices") return industryIndices.some(index => index.key === activeKey);
    if (category === "conceptIndices") return conceptIndices.some(index => index.key === activeKey);
    if (category === "customIndices") return customIndices.some(index => index.key === activeKey);
    const group = currentGroup();
    return group ? group.members.has(activeKey) : stocks.some(stock => stock.key === activeKey);
  }

  function filteredStocks() {
    const query = normalizeSearch(search.value);
    const matches = baseFilteredStocks().filter(stock => matchesSearch(stock, query));
    if (activeView === "comparison" && comparisonFilter?.enabled()) {
      const scope = comparisonScope();
      return stockComparison.sortStocks(scope.stocks.filter(stock => matchesSearch(stock, query)));
    }
    return activeView === "comparison" && stockComparison ? stockComparison.sortStocks(matches) : matches;
  }

  function baseScopeLabel() {
    return CATEGORY_NAMES[category] + (category === "favorites" ? " / " + favoriteStore.current.name
      : category === "resonance" ? " / " + (resonanceGroupInfo()?.name || "尚未生成") : "")
      + (currentGroup() ? " / " + currentGroup().name : "")
      + (category === "industryIndices" && industryIndexType !== "original" ? " / " + ({ equal: "等权", median: "中位数" })[industryIndexType] : market === "all" ? "" : " / " + ({ sh: "沪市", sz: "深市", bj: "北市" })[market]);
  }

  function syncListMembership() {
    const members = new Set(baseFilteredStocks().map(stock => stock.key));
    const label = baseScopeLabel();
    for (const badge of document.querySelectorAll(".stock-heading [data-list-membership]")) {
      const key = badge.closest(".stock-view")?.stockData.key || stockComparison?.getHighlighted();
      const included = members.has(key);
      badge.hidden = !key;
      badge.dataset.inList = String(included);
      badge.textContent = included ? "在当前列表" : "不在当前列表";
      badge.title = `${label} · 包含全部分页，不受全局搜索影响` + (included ? "" : " · 按 Ins 添加到当前列表");
    }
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
    const searching = Boolean(normalizeSearch(search.value));
    if (!searching && isIndexCategory(category) && !listAdditionStocks().some(stock => !isIndexKey(stock.key))) return { category: "all", codes: stocks.filter(stock => market === "all" || stock.exchange === market).map(stock => stock.key), label: "全部股票" };
    return { category: searching ? "list" : category, codes: filteredStocks().filter(stock => !isIndexKey(stock.key)).map(stock => stock.key),
      label: searching ? baseScopeLabel() + " · 名单内搜索“" + search.value.trim() + "”" : baseScopeLabel() };
  }
  function syncListBreadthScope() {
    const scope = activeView !== "comparison" && isIndexCategory(category) && !normalizeSearch(search.value) && !listAdditionStocks().some(stock => !isIndexKey(stock.key)) ? { codes: [], label: baseScopeLabel() } : currentListScope();
    const codes = [...new Set(scope.codes)].sort(), key = JSON.stringify([codes, scope.label]);
    if (key === listBreadthScopeKey) return;
    listBreadthScope = { codes, label: scope.label }; listBreadthScopeKey = key; ++listBreadthScopeRevision;
    app.querySelector(".stock-view")?.syncListBreadth?.();
  }
  function closedBaselineLimit() {
    const beijing = new Date(Date.now() + 8 * 3600000).toISOString();
    return beijing.slice(11, 16) < "15:00" ? new Date(Date.parse(beijing.slice(0, 10) + "T00:00:00Z") - 86400000).toISOString().slice(0, 10) : beijing.slice(0, 10);
  }

  function selectComparisonStock(key, { keepNavigationOpen = false } = {}) {
    if (!instrumentForKey(key)) return;
    if (isSyntheticKey(key)) applyDefaultIndustryBaseline();
    if (isSyntheticKey(key) && /^\d+$/.test(selectedBasePeriod())) changeTimeframe("day", { keepNavigationOpen });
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
  const comparisonIndustryType = document.getElementById("comparison-industry-type");
  let comparisonPickerPage = 0;
  function renderComparisonPicker() {
    if (!comparisonPicker?.open) return;
    const indexList = isIndexCategory(comparisonPickerType.value);
    document.getElementById("comparison-industry-type-label").hidden = comparisonPickerType.value !== "industryIndices";
    const universe = comparisonPickerType.value === "industryIndices" ? industryIndices.filter(index => comparisonIndustryType.value === "original" ? !index.synthetic : index.calculationMethod === comparisonIndustryType.value) : indexList ? indexListForCategory(comparisonPickerType.value) : stocks;
    const query = normalizeSearch(comparisonPickerSearch.value);
    const matches = universe.filter(stock => matchesSearch(stock, query));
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
    researchBasket?.close();
    comparisonIndustryType.value = industryIndexType;
    comparisonPicker.showModal(); comparisonPickerPage = 0; comparisonPickerSearch.value = "";
    renderComparisonPicker(); comparisonPickerSearch.focus();
    if (industryIndicesState === "idle") loadIndustryIndices();
  }
  comparisonPickerSearch.addEventListener("input", () => { comparisonPickerPage = 0; renderComparisonPicker(); });
  comparisonPickerType.addEventListener("change", () => { comparisonPickerPage = 0; renderComparisonPicker(); });
  comparisonIndustryType.addEventListener("change", () => { comparisonPickerPage = 0; renderComparisonPicker(); });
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
    favoriteStore.persist(); favoritesInitialized = favoriteStore.initialized;
    document.getElementById("favorite-status").textContent = favoriteStore.available ? "" : "浏览器无法保存自选，本次页面仍可使用。";
  }

  function toggleFavorite(key) {
    if (!favoriteInstruments().some(stock => stock.key === key)) return;
    if (favorites.has(key)) favoriteStore.remove([key]); else favoriteStore.add([key]);
    favoritesChanged();
    stockList.querySelector(`[data-favorite-key="${key}"]`)?.focus({ preventScroll: true });
  }

  function addCurrentStockToList() {
    const key = activeView === "quotes" ? quoteTable?.getSelected() : activeView === "comparison" ? stockComparison?.getHighlighted() : app.querySelector(".stock-view")?.stockData.key;
    const stock = instrumentForKey(key);
    if (!stock || loading || app.getAttribute("aria-busy") === "true") return false;
    if (baseFilteredStocks().some(row => row.key === key)) {
      loadStatus.textContent = stock.name + "已在当前列表，无需重复添加";
      return true;
    }
    if (category === "resonance") {
      loadStatus.textContent = "共振分组由银行共振快照自动生成，不支持手动添加到列表";
      return false;
    }
    if (category === "favorites") {
      favoriteStore.add([key]); favorites = favoriteStore.current.members;
    }
    if (!baseFilteredStocks().some(row => row.key === key)) {
      const id = currentListId();
      if (!listAdditions.has(id)) listAdditions.set(id, new Set());
      listAdditions.get(id).add(key); saveListAdditions();
    }
    if (category === "favorites") favoritesChanged();
    else filterNavigation();
    const saved = listAdditionsAvailable && (category !== "favorites" || favoriteStore.available);
    loadStatus.textContent = `已将${stock.name}添加到${baseScopeLabel()}` + (saved ? "" : " · 浏览器无法保存，本次页面仍可使用");
    return true;
  }

  function updateFavoriteControls() {
    const picker = document.getElementById("favorite-group");
    const signature = JSON.stringify(favoriteStore.groups.map(group => [group.name, group.members.size]));
    if (signature !== favoriteOptionsSignature) {
      favoriteOptionsSignature = signature;
      picker.replaceChildren(...favoriteStore.groups.map((group, i) => new Option(`${i + 1} · ${group.name}（${group.members.size}）`, String(i))));
    }
    picker.value = String(favoriteStore.active);
    document.getElementById("favorites-count").textContent = favoriteInstruments().filter(stock => favorites.has(stock.key)).length;
    const button = document.getElementById("favorite-current");
    const currentKey = activeView === "quotes" ? quoteTable?.getSelected() : activeKey;
    const stock = favoriteInstruments().find(stock => stock.key === currentKey);
    button.disabled = !stock;
    const indexOnly = activeView === "comparison" ? !comparisonScope().stocks.some(stock => !isIndexKey(stock.key)) : isIndexKey(activeKey);
    adjustmentSelect.disabled = indexOnly;
    adjustmentSelect.value = indexOnly ? "none" : adjustment;
    button.setAttribute("aria-pressed", String(favorites.has(currentKey)));
    button.textContent = (favorites.has(currentKey) ? "★ 已自选" : "☆ 加入自选") + " · " + favoriteStore.current.name;
    button.setAttribute("aria-label", stock ? (favorites.has(currentKey) ? "从" + favoriteStore.current.name + "移出 " : "加入" + favoriteStore.current.name + " ") + stock.name : "加入自选");
    button.title = button.getAttribute("aria-label") + "（Alt+W）";
    syncBasketCurrentButton();
  }
  function syncBasketCurrentButton(currentKey = activeView === "quotes" ? quoteTable?.getSelected() : activeView === "comparison" ? stockComparison?.getHighlighted() : activeKey) {
    const btn = document.getElementById("basket-current-stock");
    if (!btn) return;
    const stock = instrumentForKey(currentKey);
    const inBasket = Boolean(stock && researchBasket?.has(currentKey));
    btn.disabled = !stock;
    btn.setAttribute("aria-pressed", String(inBasket));
    btn.textContent = inBasket ? "✓ 已在篮子" : "+ 篮子";
    btn.title = stock ? (inBasket ? "从标的篮子移出 " : "加入标的篮子 ") + stock.name : "加入标的篮子";
  }

  function syncNavigationTabs() {
    const favoritesTab = category === "favorites", resonanceTab = category === "resonance";
    for (const button of document.querySelectorAll("[data-navigation-tab]")) {
      const active = button.dataset.navigationTab === (favoritesTab ? "favorites" : resonanceTab ? "resonance" : "other");
      button.setAttribute("aria-selected", String(active)); button.tabIndex = active ? 0 : -1;
    }
    const favoritePanel = document.getElementById("stock-favorites-panel");
    const otherPanel = document.getElementById("stock-other-panel");
    const resonancePanel = document.getElementById("stock-resonance-panel");
    favoritePanel.hidden = !favoritesTab; otherPanel.hidden = favoritesTab || resonanceTab;
    resonancePanel.hidden = !resonanceTab;
    if (!resonanceTab) {
      const panel = favoritesTab ? favoritePanel : otherPanel, groupPanel = document.getElementById("group-panel");
      if (groupPanel.parentElement !== panel) panel.append(groupPanel);
      groupPanel.setAttribute("aria-label", favoritesTab ? "自选来源" : "分类筛选");
    }
  }
  function renderGroupControls() {
    syncNavigationTabs();
    const hasGroups = Object.hasOwn(groups, category);
    document.getElementById("group-panel").hidden = category === "all" || category === "resonance" || isIndexCategory(category);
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
      const matching = groups[category].filter(group => matchesSearch(group, query, ["name", "section", "searchKeys"]));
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
    let note = category === "favorites" ? favoriteStore.current.name + "保存在此浏览器；导入时合并到当前组。" : "通达信本地分类 · 选择分类筛选股票";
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
        favoriteStore.seed(tdxWatchlist); favorites = favoriteStore.current.members;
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
        maBullStatistics?.groupsChanged?.();
        const stock = stocks.find(item => item.key === activeKey);
        if (stock) chartMarkers.setStockContext(stock, groups.industry.filter(group => group.members.has(stock.key)));
        for (const view of views.values()) view.syncIndustry?.();
      }
    }
  }

  let industryIndicesPromise = null;
  function applyDefaultIndustryBaseline() {
    if (industryBaselineDate || !industryDefaultBaselineDate) return;
    industryBaselineDate = industryDefaultBaselineDate;
    document.getElementById("industry-baseline-date").value = industryBaselineDate;
  }
  function loadIndustryIndices({ catalogOnly = false } = {}) {
    if (industryIndicesState === "loading") return industryIndicesPromise;
    industryIndicesPromise = readIndustryIndices(industryIndicesState !== "idle", catalogOnly);
    return industryIndicesPromise;
  }
  async function readIndustryIndices(refresh = false, catalogOnly = false) {
    const version = ++industryIndicesVersion;
    industryIndicesState = "loading"; industryIndicesError = "";
    renderNavigation(); favoriteManager?.sync();
    try {
      // Reference-marker controls may already have fetched the same catalog.
      const payload = (!refresh && boardIndicesPayload) || await requestData("/api/board-indices");
      if (version !== industryIndicesVersion) return;
      if (!Array.isArray(payload.indices)) throw new Error("指数目录格式无效。");
      const indices = payload.indices.filter(index => ["行业", "行业（旧版）", "概念", "自定义", ...MARKET_INDEX_CATEGORIES].includes(index.category)).map(index => {
        if (index.synthetic) {
          if (!isSyntheticKey(index.id) || !["equal", "median"].includes(index.calculationMethod) || typeof index.name !== "string" || index.exchange != null || index.code != null) throw new Error("合成指数目录格式无效。");
          return { ...index, key: index.id, boardId: index.id, code: `${index.industryLevel} · ${index.memberTotal}只` };
        }
        if (!/^(sh|sz|bj):\d{6}$/.test(index.id) || typeof index.name !== "string" || typeof index.code !== "string"
          || !["sh", "sz", "bj"].includes(index.exchange)) throw new Error("指数目录格式无效。");
        return { ...index, key: "index-" + index.id.replace(":", "-"), boardId: index.id };
      });
      indexCatalog = indices;
      marketIndices = indices.filter(index => MARKET_INDEX_CATEGORIES.includes(index.category));
      industryIndices = indices.filter(index => ["行业", "行业（旧版）"].includes(index.category));
      conceptIndices = indices.filter(index => index.category === "概念");
      customIndices = indices.filter(index => index.category === "自定义");
      industryCalendar = payload.meta?.industryCalendar || [];
      industryCalendarSource = payload.meta?.industryCalendarSource || "";
      industryDefaultBaselineDate = payload.meta?.industryBaselineDate || "";
      // Reading the global catalog must not change comparison or statistics context.
      if (!catalogOnly || ["industryIndices", "industry", "concept", "style", "board"].includes(category)) applyDefaultIndustryBaseline();
      industryBaselineError = industryBaselineDate && industryCalendar.length && !industryCalendar.includes(industryBaselineDate) ? "已保存基准日期不在已收盘交易日历中，请重新应用。" : payload.meta?.industryIndexError || "";
      document.getElementById("industry-baseline-date").value = industryBaselineDate;
      industryIndicesState = "ready";
    } catch (error) {
      if (version !== industryIndicesVersion) return;
      industryIndicesState = "error"; industryIndicesError = error.message;
    } finally { if (version === industryIndicesVersion) { renderNavigation(); renderComparisonPicker(); favoriteManager?.sync(); } }
  }

  let bankResonancePromise = null;
  function validateBankResonance(value) {
    if (!value || typeof value.generated !== "boolean" || !value.groups || typeof value.groups !== "object"
      || !Array.isArray(value.indices)) throw new Error("银行共振快照格式无效。");
    const checkGroup = (group, id) => {
      if (!group || group.id !== id || typeof group.name !== "string" || !Array.isArray(group.codes)
        || !Array.isArray(group.members) || group.count !== group.codes.length) throw new Error("共振分组格式无效。");
    };
    for (const [id] of BANK_RESONANCE_GROUPS) checkGroup(value.groups[id], id);
    if (value.generated && (!value.window || value.window.days !== 240 || typeof value.computedAt !== "string")) throw new Error("银行共振窗口格式无效。");
    const oil = value.oilGrouping;
    if (oil?.status === "ready") {
      if (oil.parentGroupId !== "bank-remainder" || typeof oil.reference?.name !== "string"
        || !Number.isInteger(oil.reference.memberTotal)) throw new Error("石油分组基准格式无效。");
      for (const [id] of OIL_RESONANCE_GROUPS) checkGroup(oil.groups?.[id], id);
    }
    return value;
  }
  function renderBankResonanceControls() {
    const select = document.getElementById("resonance-group");
    const oil = bankResonance?.oilGrouping;
    const oilReady = oil?.status === "ready";
    if (select.options.length !== BANK_RESONANCE_GROUPS.length + (oilReady ? OIL_RESONANCE_GROUPS.length : 0)) {
      select.replaceChildren(...BANK_RESONANCE_GROUPS.map(([id, name]) => new Option(name, id)));
      if (oilReady) {
        const children = document.createElement("optgroup");
        children.label = "银行其余 · 石油分组";
        children.append(...OIL_RESONANCE_GROUPS.map(([id, name]) => new Option(name, id)));
        select.append(children);
      }
    }
    const selected = resonanceGroupInfo();
    const oilSelected = oilReady && isOilResonanceGroup(bankResonanceGroup);
    const generated = bankResonance?.generated === true;
    for (const option of select.options) {
      const group = resonanceGroupInfo(option.value);
      option.textContent = generated ? `${group.name}（${group.count}）` : group.name;
    }
    select.value = isOilResonanceGroup(bankResonanceGroup) && !oilReady ? "bank-remainder" : bankResonanceGroup;
    select.disabled = bankResonanceState === "loading";
    document.getElementById("resonance-count").textContent = generated ? String(selected.count) : "—";
    document.getElementById("refresh-bank-resonance").disabled = Boolean(bankResonanceTask) || bankResonanceState === "loading";
    document.getElementById("cancel-bank-resonance").hidden = !bankResonanceTask;
    const progress = document.getElementById("resonance-progress");
    progress.hidden = !bankResonanceTask;
    if (bankResonanceTask) progress.textContent = `${bankResonanceTask.phase || "正在刷新"} · ${bankResonanceTask.processed || 0}/${bankResonanceTask.total || 0}`;
    const status = document.getElementById("resonance-status");
    status.className = "section-note";
    if (bankResonanceError) status.textContent = bankResonanceError;
    else if (bankResonanceState === "loading") status.textContent = "正在读取银行共振快照…";
    else if (!bankResonance?.generated) status.textContent = "尚未生成快照；请点击“刷新银行共振指数”。";
    else {
      const empty = selected.count === 0 ? ` · ${selected.name} 当前无成分股` : "";
      const coverage = oilSelected ? `银行其余 ${bankResonance.groups["bank-remainder"].count}只`
        : `有效240日 ${bankResonance.diagnostics.eligible240}只 · 样本不足 ${bankResonance.diagnostics.insufficient}只`;
      status.textContent = `快照 ${bankResonance.computedAt} · 窗口 ${bankResonance.window.start}—${bankResonance.window.end} · ${coverage}${empty}`;
    }
    const refreshThreshold = bankResonance?.refreshThresholdPct;
    const threshold = generated ? bankResonance.window.thresholdPct : refreshThreshold;
    const thresholdNote = Number.isFinite(threshold) ? ` · 同向或反向严格大于${threshold}%` : "";
    const refreshNote = generated && Number.isFinite(refreshThreshold) && threshold !== refreshThreshold
      ? ` · 刷新后采用${refreshThreshold}%阈值` : "";
    const bank = generated ? `${bankResonance.bankReference.name} ${bankResonance.bankReference.memberTotal}只` : "当前银行行业成员等权指数";
    const reference = oilSelected ? `石油基准：${oil.reference.name} ${oil.reference.memberTotal}只 · 范围：银行其余` : `银行基准：${bank}`;
    const oilNote = bankResonanceGroup === "bank-remainder" && generated && !oilReady
      ? ` ${oil?.message || "点击刷新生成石油子分组。"}` : "";
    document.getElementById("resonance-note").textContent = `${reference} · 最近240日${thresholdNote}${refreshNote} · 平盘不计分母 · 分组只读，不修改自选组。点击刷新会补齐缺失的历史交易日因子，已有缓存不重复请求。${oilNote}`;
    if (category === "resonance") {
      stockList.setAttribute("aria-label", "选择共振分组股票");
      document.querySelector(".stock-list-scope").textContent = `股票 / 共振分组 · ${selected?.name || "尚未生成"}`;
    }
  }
  async function loadBankResonance(force = false) {
    if (bankResonanceState === "loading" && !force && bankResonancePromise) return bankResonancePromise;
    const version = ++bankResonanceVersion;
    bankResonanceState = "loading"; bankResonanceError = "";
    bankResonancePromise = (async () => {
      try {
        const payload = validateBankResonance(await requestData("/api/bank-resonance"));
        if (version !== bankResonanceVersion) return;
        bankResonance = payload;
        if (isOilResonanceGroup(bankResonanceGroup) && payload.oilGrouping?.status !== "ready") bankResonanceGroup = "bank-remainder";
        bankResonanceState = "ready";
        if (payload.job && ["queued", "running"].includes(payload.job.status) && !bankResonanceTask) {
          void pollBankResonanceJob(payload.job);
        }
      } catch (error) {
        if (version !== bankResonanceVersion) return;
        bankResonanceState = "error"; bankResonanceError = "银行共振读取失败：" + error.message;
      } finally {
        if (version === bankResonanceVersion) {
          renderBankResonanceControls();
          if (category === "resonance") filterNavigation();
          else if (category === "customIndices") renderNavigation();
        }
      }
    })();
    return bankResonancePromise;
  }
  async function pollBankResonanceJob(job) {
    if (bankResonanceTask?.id === job.id) return;
    bankResonanceTask = { id: job.id, phase: job.phase, processed: job.processed, total: job.total };
    renderBankResonanceControls();
    try {
      while (bankResonanceTask?.id === job.id) {
        if (!["queued", "running"].includes(job.status)) break;
        await new Promise(resolve => setTimeout(resolve, 500));
        job = await requestData("/api/indicator-stats/jobs/" + encodeURIComponent(job.id));
        bankResonanceTask = { id: job.id, phase: job.phase, processed: job.processed, total: job.total };
        renderBankResonanceControls();
      }
      const complete = job.status === "complete";
      bankResonanceTask = null;
      if (complete) {
        await loadBankResonance(true);
        boardIndicesPayload = null;
        await loadIndustryIndices({ catalogOnly: true, refresh: true });
        invalidateIndustryViews();
        if (category === "customIndices") renderNavigation();
      } else {
        bankResonanceError = "银行共振刷新失败：" + (job.error || "任务已取消。");
      }
    } catch (error) {
      bankResonanceTask = null;
      bankResonanceError = "银行共振刷新失败：" + error.message;
    }
    renderBankResonanceControls();
    if (category === "resonance") filterNavigation();
  }
  async function refreshBankResonance() {
    if (bankResonanceTask) return;
    bankResonanceError = "";
    bankResonanceTask = { id: null, phase: "等待银行共振刷新", processed: 0, total: 0 };
    renderBankResonanceControls();
    try {
      const job = await requestData("/api/indicator-stats/jobs", { method: "POST", body: { consumer: "bank-resonance", refresh: true } });
      bankResonanceTask = null;
      await pollBankResonanceJob(job);
    } catch (error) {
      bankResonanceTask = null; bankResonanceError = "银行共振刷新失败：" + error.message;
      renderBankResonanceControls();
    }
  }

  function clearChartForEmptyList() {
    if (activeView !== "chart" || !app.querySelector(".stock-view") && !activeKey) return;
    ++selectionVersion; selectionRequest?.abort(); selectionRequest = null;
    activeKey = null; displayedSelection = null;
    app.setAttribute("aria-busy", "false"); stockLoadToast.hidden = true;
    app.innerHTML = '<section class="state-panel empty-list-panel" role="status"><h2>当前列表为空</h2><p>请选择包含股票或指数的自选组、分类或市场范围后继续分析。</p></section>';
    mountLayoutControls();
    window.KlineDataStatus?.setContext({ stock: null });
    stockEventMarkers?.contextChanged();
    chartStatisticsMarkers?.contextChanged();
    stockComparison?.waitForContext();
    const statusSummary = document.getElementById("data-status")?.querySelector("summary");
    if (statusSummary) statusSummary.textContent = "数据状态 · 当前列表为空";
    setPageTitle("行情分析 · K线研究台");
  }
  function renderNavigation() {
    renderBankResonanceControls();
    const searching = Boolean(normalizeSearch(search.value));
    const currentId = currentListId(), baseEmpty = !searching && !(isIndexCategory(category) && industryIndicesState !== "ready") && !baseFilteredStocks().length;
    if (baseEmpty) {
      if (emptyComparisonListCleared !== currentId) {
        if (comparisonAddedStocks.size) {
          comparisonAddedStocks.clear();
          queuePreferenceSave();
        }
        emptyComparisonListCleared = currentId;
      }
    } else emptyComparisonListCleared = "";
    const matches = filteredStocks();
    const indexList = isIndexCategory(category), universe = withListAdditions(indexList ? indexListForCategory(category)
      : category === "favorites" ? favoriteInstruments()
        : category === "resonance" ? (resonanceGroupInfo()?.codes || []).map(instrumentForKey).filter(Boolean) : stocks);
    const mixedFavorites = category === "favorites" && [...favorites].some(isIndexKey);
    const indexLabel = CATEGORY_NAMES[category];
    const counts = indexList || category === "resonance" ? universe.reduce((result, index) => {
      result[index.exchange] = (result[index.exchange] || 0) + 1; return result;
    }, { sh: 0, sz: 0, bj: 0 }) : stockMarketCounts;
    document.getElementById("market-counts").textContent = `沪 ${counts.sh ?? "—"} · 深 ${counts.sz ?? "—"} · 北 ${counts.bj ?? "—"}`;
    document.querySelector("#stock-navigation .nav-heading h2").textContent = "股票列表";
    stockList.setAttribute("aria-label", searching || mixedFavorites ? "选择股票或指数" : indexList ? "选择" + indexLabel : "选择股票");
    document.getElementById("industry-index-controls").hidden = !indexList;
    const syntheticList = category === "industryIndices" && industryIndexType !== "original" || category === "customIndices";
    document.getElementById("industry-index-settings").hidden = category !== "industryIndices";
    document.getElementById("industry-index-type").value = industryIndexType;
    document.getElementById("industry-baseline-controls").hidden = category !== "industryIndices" || industryIndexType === "original";
    document.getElementById("industry-baseline-status").textContent = industryBaselineError || `已应用 ${industryBaselineDate || "—"} · 日历：${industryCalendarSource || "暂无"} · 基准日收盘1000点`;
    document.querySelector(".market-tabs").hidden = syntheticList;
    document.getElementById("market-counts").hidden = syntheticList;
    document.getElementById("reload-industry-indices").disabled = industryIndicesState === "loading";
    document.getElementById("reload-industry-indices").textContent = category === "customIndices" ? "刷新指数目录" : "刷新" + indexLabel;
    const customMeta = bankResonance?.generated ? `快照 ${bankResonance.computedAt?.slice(0, 16) || "—"} · ${bankResonance.window?.start || "—"}—${bankResonance.window?.end || "—"} · 手动刷新` : "尚未生成快照，请在左侧“共振”页签手动刷新";
    document.getElementById("industry-index-status").textContent = industryIndicesState === "loading" ? "正在读取" + indexLabel + "…"
      : industryIndicesState === "error" ? indexLabel + "读取失败：" + industryIndicesError
        : category === "customIndices" ? customMeta + " · " + (activeView === "comparison" ? "点击高亮对比" : "点击查看K线")
          : (syntheticList ? "固定基期累计收益 · 成分股归一化价格合成K线 · 跨沪深北" : "通达信" + indexLabel + " · 原始点位") + " · " + (activeView === "comparison" ? "点击高亮对比" : "点击查看K线");
    document.querySelector('label[for="stock-search"]').textContent = "名单内搜索股票／指数";
    search.title = stockSearchTitle;
    document.querySelector(".stock-list-scope").textContent = activeView === "quotes" ? "股票 / 指数 · 最新报价"
      : searching || mixedFavorites ? "股票 / 指数 · 最新值"
        : category === "resonance" ? "股票 / 共振分组 · " + (resonanceGroupInfo()?.name || "尚未生成")
          : indexList ? indexLabel + " / 最新点位" : "股票 / 最新收盘";
    document.getElementById("stock-window-price-caption").textContent = activeView === "quotes" ? "最新报价" : searching || mixedFavorites ? "最新值" : indexList ? "最新点位" : "最新收盘";
    if (activeView !== "comparison") document.querySelector(".list-caption > span:last-child").textContent = activeView === "quotes" ? "报价涨跌" : !searching && syntheticList ? "基期累计" : "年内涨跌";
    const searchStatus = document.getElementById("stock-search-status");
    searchStatus.hidden = !searching;
    searchStatus.textContent = "名单内搜索 · " + baseScopeLabel() + " · 确认或收起后保留搜索词，清空恢复名单";
    document.getElementById("retry-search-indices").hidden = true;
    renderComparisonAdditions();
    const totalPages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(page, totalPages - 1);
    stockList.replaceChildren();
    for (const stock of matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = document.createElement("div");
      row.className = "stock-row" + (indexList ? " industry-index-row" + (category === "conceptIndices" ? " concept-index-row" : category === "marketIndices" ? " market-index-row" : "") : "");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "stock-nav";
      button.dataset.key = stock.key;
      const unavailable = stock.custom && stock.generated === false ? stock.unavailableReason || "尚未生成" : "";
      button.setAttribute("aria-label", (activeView === "comparison" ? "高亮" : "查看") + stock.name + " " + stock.code
        + " · " + instrumentTypeLabel(stock) + (unavailable ? " · " + unavailable : ""));
      button.setAttribute("aria-current", String(stock.key === (activeView === "quotes" ? quoteTable?.getSelected() : activeView === "comparison" ? comparisonStockKey : activeKey)));
      const quote = activeView === "quotes" ? quoteTable?.getQuote(stock.key) : null;
      const summary = activeView === "quotes" ? quote?.latest != null ? { close: quote.latest, change: quote.changePct } : null : summaries.get(stockCacheKey(stock.key));
      const rank = activeView === "comparison" ? stockComparison?.getRanking(stock.key) : null;
      const resonanceMember = category === "resonance"
        ? (resonanceGroupInfo()?.members || []).find(row => row.key === stock.key) : null;
      const change = activeView === "comparison" ? rank?.value
        : resonanceMember ? (["bank-opposite", "oil-opposite"].includes(bankResonanceGroup) ? resonanceMember.oppositePct : resonanceMember.samePct)
          : summary?.change;
      const changeTitle = rank?.reason || (resonanceMember
        ? `同向 ${Number.isFinite(resonanceMember.samePct) ? resonanceMember.samePct.toFixed(2) + "%" : "—"} · 反向 ${Number.isFinite(resonanceMember.oppositePct) ? resonanceMember.oppositePct.toFixed(2) + "%" : "—"} · 有效 ${resonanceMember.commonDays}/240${resonanceMember.reason ? " · " + resonanceMember.reason : ""}`
        : quote?.missing?.changePct || "");
      button.title = changeTitle;
      button.innerHTML = `<span class="nav-line"><strong title="${escapeHTML(stock.name)}">${escapeHTML(stock.name)}</strong><span class="nav-change ${direction(change)}" title="${escapeHTML(changeTitle)}">${Number.isFinite(change) ? signed(change) + "%" : "—"}</span></span><span class="nav-line"><span class="nav-code" title="${escapeHTML(stock.code)}">${escapeHTML(stock.code)}</span><span class="nav-price${summary ? "" : " unloaded"}" title="${escapeHTML(unavailable || quote?.missing?.latest || "")}">${summary ? summary.close.toFixed(2) : activeView === "quotes" ? quote ? "—" : "正在报价" : unavailable ? "待刷新" : activeView === "comparison" ? "点击高亮" : "点击加载"}</span></span>`;
      if (searching) {
        const type = document.createElement("span"); type.className = "nav-instrument-type";
        type.textContent = instrumentTypeLabel(stock); button.append(type);
        const reason = activeView === "comparison" ? comparisonFilter?.reason(stock.key) : "";
        if (reason) { type.textContent += " · " + reason; button.title = reason; }
      }
      button.addEventListener("click", () => {
        closeStockNavigation();
        if (activeView === "comparison") selectComparisonStock(stock.key);
        else if (activeView === "quotes") { quoteTable.select(stock.key); quoteTable.focus(); }
        else selectStock(stock.key);
      });
      const favorite = document.createElement("button");
      favorite.type = "button";
      favorite.className = "favorite-toggle";
      favorite.dataset.favoriteKey = stock.key;
      favorite.textContent = favorites.has(stock.key) ? "★" : "☆";
      favorite.setAttribute("aria-pressed", String(favorites.has(stock.key)));
      favorite.title = (favorites.has(stock.key) ? "从" + favoriteStore.current.name + "移出 " : "加入" + favoriteStore.current.name + " ") + stock.name;
      favorite.setAttribute("aria-label", favorite.title + " " + stock.code);
      favorite.addEventListener("click", () => toggleFavorite(stock.key));
      row.append(button, favorite);
      if (indexList) favorite.remove();
      stockList.appendChild(row);
    }
    const scopeTotal = activeView === "comparison" && comparisonFilter?.enabled() ? comparisonCandidates().stocks.length : baseFilteredStocks().length;
    document.getElementById("stock-count").textContent = matches.length === scopeTotal ? scopeTotal : matches.length + "/" + scopeTotal;
    document.getElementById("search-empty").hidden = matches.length > 0 || (!searching && (indexList ? industryIndicesState !== "ready" : !stocks.length));
    document.getElementById("search-empty").textContent = searching ? "当前名单内没有匹配的股票或指数" : indexList ? "本地目录没有符合筛选的" + indexLabel + "，请更新通达信板块数据。"
      : mixedFavorites && industryIndicesState !== "ready" ? industryIndicesState === "error" ? "指数目录读取失败，请在自选管理中刷新。" : "正在读取自选指数目录…"
      : category === "favorites" && !favorites.size ? "暂无自选，可在管理中添加股票或指数。" : mixedFavorites ? "当前筛选下没有匹配的对象" : "当前筛选下没有匹配的股票";
    document.getElementById("nav-page").textContent = (page + 1) + " / " + totalPages;
    document.getElementById("nav-prev").disabled = page === 0;
    document.getElementById("nav-next").disabled = page === totalPages - 1;
    document.getElementById("nav-pagination").hidden = !universe.length;
    updateFavoriteControls();
    globalStockSearch?.sync();
    syncListMembership();
    document.getElementById("clear-list-additions").hidden = !listAdditionStocks().length;
    marketStatistics?.scopeChanged();
    indicatorStatistics?.scopeChanged();
    maBullStatistics?.scopeChanged?.();
    stockComparison?.scopeChanged();
    chartStatisticsMarkers?.contextChanged();
    syncListBreadthScope();
    if (activeView === "quotes") quoteTable?.syncScope();
    if (activeView === "chart" && stocks.length && !searching && !loading) {
      if (!matches.length && !scopeAllowsActive()) clearChartForEmptyList();
      else if (!activeKey && !loading) void selectStock(matches[0].key, false, false);
    }
  }

  function filterNavigation() {
    page = 0;
    renderNavigation();
    stockList.scrollTop = 0;
  }

  async function selectFromKeyboard(stock, index, options = {}) {
    if (!stock) return;
    page = Math.floor(index / PAGE_SIZE);
    if (activeView === "quotes") { quoteTable.select(stock.key); return; }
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
    const current = matches.findIndex(stock => stock.key === (activeView === "quotes" ? quoteTable?.getSelected() : activeView === "comparison" ? comparisonStockKey : activeKey));
    const next = current < 0 ? (step > 0 ? 0 : matches.length - 1) : Math.max(0, Math.min(matches.length - 1, current + step));
    if (next !== current) selectFromKeyboard(matches[next], next, options);
  }

  function showView(view, { runAll = false, followComparisonSelection = true, loadChart = true, keepNavigationOpen = false, statisticsUserAction = false } = {}) {
    if (view !== activeView && isChartFullscreen()) {
      return document.exitFullscreen().then(() => showView(view, { runAll, followComparisonSelection, loadChart, keepNavigationOpen, statisticsUserAction }), () => {});
    }
    if (view !== activeView) app.querySelector(".stock-view")?.stopPlayback?.();
    if (view !== activeView) app.querySelector(".stock-view")?.pause?.();
    const comparisonKey = followComparisonSelection && activeView === "comparison" && ["chart", "trading"].includes(view)
      ? stockComparison?.getHighlighted() : null;
    activeView = view;
    comparisonFilter?.activate(view === "comparison");
    document.body.dataset.workspaceView = view;
    document.getElementById("stock-quotes").hidden = view !== "quotes";
    quoteTable?.activate(view === "quotes");
    window.KlineDataStatus?.setContext({ view });
    app.hidden = !isChartView();
    document.querySelector(".data-toolbar").hidden = !isChartView() && view !== "comparison";
    document.getElementById("favorite-current").hidden = view === "comparison";
    document.getElementById("resume-chart-shortcuts").hidden = view === "comparison";
    document.getElementById("stock-comparison").hidden = view !== "comparison";
    document.getElementById("comparison-help").hidden = view !== "comparison";
    document.getElementById("data-status").hidden = view === "comparison" || view === "quotes";
    document.getElementById("comparison-sort").hidden = view !== "comparison";
    document.querySelector(".list-caption > span:last-child").textContent = view === "comparison" ? stockComparison?.getSortLabel() || "窗口涨幅 ↓" : "年内涨跌";
    stockComparison?.activate(view === "comparison");
    const selection = comparisonKey && comparisonKey !== activeKey && instrumentForKey(comparisonKey)
      ? selectStock(comparisonKey, false, false) : null;
    tradingSystem?.activate(view === "trading", { runAll });
    document.getElementById("tool-tab-primary").textContent = view === "trading" ? "策略" : view === "chart" ? "图表" : view === "comparison" ? "对比" : "工具";
    const toolTabs = { primary: true, backgrounds: isChartView(), colors: isChartView(), subIndicators: isChartView(), references: isChartView() || view === "comparison", information: isChartView() || view === "comparison" };
    for (const button of document.querySelectorAll("[data-tool-tab]")) {
      const allowed = toolTabs[button.dataset.toolTab];
      button.hidden = !allowed; button.disabled = !allowed;
    }
    const v3GroupsEl = document.querySelector(".v3-tool-groups");
    if (v3GroupsEl) v3GroupsEl.hidden = view !== "chart";
    document.querySelector(".tool-tabs").hidden = document.querySelectorAll("[data-tool-tab]:not([hidden])").length < 2;
    selectToolTab("primary");
    document.getElementById("chart-indicators").hidden = view !== "chart";
    document.getElementById("statistics-workspace").hidden = view !== "statistics";
    document.getElementById("market-statistics").hidden = view !== "statistics" || statisticsTab === "indicators" || statisticsTab === "ma-bull";
    document.getElementById("indicator-statistics").hidden = view !== "statistics" || statisticsTab !== "indicators";
    document.getElementById("ma-bull-statistics").hidden = view !== "statistics" || statisticsTab !== "ma-bull";
    indicatorStatistics?.activate(view === "statistics" && statisticsTab === "indicators");
    maBullStatistics?.activate(view === "statistics" && statisticsTab === "ma-bull");
    marketStatistics?.setRadarPane?.(statisticsTab === "segments" ? "segments" : "matrix", { userAction: statisticsUserAction });
    for (const button of document.querySelectorAll("[data-statistics-tab]")) { button.setAttribute("aria-selected", String(button.dataset.statisticsTab === statisticsTab)); button.tabIndex = button.dataset.statisticsTab === statisticsTab ? 0 : -1; }
    document.getElementById("stats-shortcuts").hidden = view !== "statistics";
    for (const button of document.querySelectorAll("[data-view]")) button.setAttribute("aria-pressed", String(button.dataset.view === view));
    if (view === "quotes") {
      updateQuoteTitle();
    } else if (view === "comparison") {
      setPageTitle("同图对比 · K线研究台");
    } else if (view === "statistics") {
      setPageTitle((statisticsTab === "indicators" ? "指标广度与情绪" : statisticsTab === "ma-bull" ? "多头均线与回踩" : statisticsTab === "segments" ? "指数分段与区间对照" : "市场雷达") + " · K线研究台");
      if (statisticsTab !== "indicators" && statisticsTab !== "ma-bull") marketStatistics?.activate();
    } else {
      const stock = instrumentForKey(activeKey);
      setPageTitle((stock ? stock.name + " · " : "") + (view === "trading" ? "交易系统 · " : "") + chartPeriodLabel() + "K线分析");
      app.querySelector(".stock-view")?.syncVisibility?.();
    }
    syncChipCosts();
    mountLayoutControls();
    if (!keepNavigationOpen) { if (view === "quotes") closeStockNavigation(); else closeMobileSidebar(); }
    renderNavigation();
    stockEventMarkers?.contextChanged();
    queuePreferenceSave();
    if (loadChart && isChartView() && activeKey && !loading && app.getAttribute("aria-busy") !== "true"
      && (!app.querySelector(".stock-view") || !views.has(stockCacheKey()))) return selectStock(activeKey, false, false);
    if (view === "comparison" && app.getAttribute("aria-busy") !== "true" && !app.querySelector(".stock-view")) {
      const scope = comparisonScope().stocks;
      const reference = [quoteTable?.getSelected(), stockComparison?.getHighlighted(), activeKey].find(key => scope.some(stock => stock.key === key)) || scope[0]?.key;
      if (reference) return selectStock(reference, false, false);
    }
    return selection;
  }

  function updateQuoteTitle() {
    if (activeView !== "quotes") return;
    const stock = instrumentForKey(quoteTable?.getSelected());
    setPageTitle((stock ? stock.name + " · " : "") + "股票列表 · " + baseScopeLabel());
  }
  function enterQuotes() {
    if (activeView === "quotes") { quoteTable.focus(); return; }
    if (document.fullscreenElement) {
      if (!quoteEntryPending) {
        quoteEntryPending = true;
        document.exitFullscreen().then(() => { quoteEntryPending = false; enterQuotes(); }, () => { quoteEntryPending = false; });
      }
      return;
    }
    quoteReturn = { view: activeView, category, otherCategory, market, search: search.value, groupSearch: groupSearch.value,
      favoriteGroup: favoriteStore.active, groups: new Map(groupSelections), industryIndexType, page };
    selectionVersion++; selectionRequest?.abort(); app.setAttribute("aria-busy", "false"); stockLoadToast.hidden = true;
    for (const node of app.querySelector(".stock-view")?.children || []) node.inert = false;
    category = "favorites"; market = "all"; search.value = groupSearch.value = "";
    for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === category));
    for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === market));
    renderGroupControls(); showView("quotes"); quoteTable.focus();
  }
  function leaveQuotes() {
    const source = quoteReturn; quoteReturn = null;
    if (source) {
      category = source.category; otherCategory = source.otherCategory; market = source.market;
      page = source.page; search.value = source.search; groupSearch.value = source.groupSearch; industryIndexType = source.industryIndexType;
      favoriteStore.select(source.favoriteGroup); favorites = favoriteStore.current.members;
      groupSelections.clear(); for (const [kind, id] of source.groups) groupSelections.set(kind, id);
      for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === category));
      for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === market));
      renderGroupControls();
    }
    showView(source?.view || "chart");
  }
  async function openQuoteStock(key, { preserveNavigation = false } = {}) {
    if (!instrumentForKey(key)) return;
    const version = ++quoteOpenVersion;
    const current = () => version === quoteOpenVersion && activeKey === key && isChartView();
    const targetDate = quoteTable.getDate();
    let dailyFallback = false;
    if (targetDate && /^\d+$/.test(timeframe) && targetDate.slice(0, 4) !== String(YEAR)) { setTimeframe("day"); dailyFallback = true; }
    if (!preserveNavigation) { search.blur(); closeStockNavigation(); }
    if (!await selectStock(key, false, true, false, { keepNavigationOpen: preserveNavigation }) || !current()) return;
    if (targetDate) {
      let card = app.querySelector(".stock-view");
      if (!card?.locateQuoteDate?.(targetDate) && timeframe !== "day") {
        setTimeframe("day");
        if (!await selectStock(key, false, true, false, { keepNavigationOpen: preserveNavigation }) || !current()) return;
        card = app.querySelector(".stock-view"); dailyFallback = true;
      }
      if (!card?.locateQuoteDate?.(targetDate) && timeframe === "day" && !isSyntheticKey(key)) {
        if (!await selectStock(key, false, true, false, { quoteDate: targetDate, keepNavigationOpen: preserveNavigation }) || !current()) return;
        card = app.querySelector(".stock-view");
      }
      const found = card?.locateQuoteDate?.(targetDate);
      if (dailyFallback || !found) {
        window.KlineDataStatus?.setContext({ notice: found ? "当前分钟历史无法覆盖所选日期，已切换日线并定位。" : "本地日线缺少所选日期，未用相邻日期替代。" });
      }
    }
    queuePreferenceSave();
  }

  const missingFactorError = error => typeof error?.message === "string" && error.message.includes("复权因子");
  const FACTOR_FALLBACK_NOTE = "本地没有可用复权因子，已按不复权显示。";
  function showUnadjustedFallback(view) {
    const note = view?.querySelector(".period-notice");
    if (note) {
      note.hidden = false;
      if (!note.textContent.includes(FACTOR_FALLBACK_NOTE)) note.textContent = note.textContent ? FACTOR_FALLBACK_NOTE + " " + note.textContent : FACTOR_FALLBACK_NOTE;
      return;
    }
    const panel = view?.querySelector(".state-panel p");
    if (panel && !panel.textContent.includes(FACTOR_FALLBACK_NOTE)) panel.textContent = FACTOR_FALLBACK_NOTE + " " + panel.textContent;
  }
  async function selectStock(key, refresh = false, reveal = true, preserveMarkerSources = false, { keepNavigationOpen = false, quoteDate = null, unadjustedFallback = false } = {}) {
    const stock = instrumentForKey(key);
    if (!stock) return;
    if (isSyntheticKey(key) || activeView === "comparison" && comparisonCandidates().stocks.some(stock => isSyntheticKey(stock.key))) applyDefaultIndustryBaseline();
    if (refresh) baselineStatsStore.refresh();
    if ((isSyntheticKey(key) || activeView === "comparison" && comparisonCandidates().stocks.some(stock => isSyntheticKey(stock.key))) && /^\d+$/.test(selectedBasePeriod())) { cycleBasePeriod = "day"; setTimeframe("day"); }
    else if (isIndexKey(key) && key !== activeKey && !stock.hasMinuteData && /^\d+$/.test(timeframe)) setTimeframe("day");
    if (mobileSidebar === "left" && !keepNavigationOpen) closeMobileSidebar();
    if (isChartFullscreen() && fullscreenNavigationOpen && !keepNavigationOpen) closeStockNavigation();
    layoutControlsHome.append(layoutControls);
    layoutControlsHome.hidden = false;
    if (reveal && !isChartView()) showView("chart", { followComparisonSelection: false, loadChart: false, keepNavigationOpen });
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
    if (views.get(cacheKey)?.stockData.meta?.quoteDate !== (quoteDate || undefined)) {
      if (views.get(cacheKey) !== retainedView) views.get(cacheKey)?.dispose?.();
      views.delete(cacheKey);
    }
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
        const path = quoteDate && period === "day" ? `/api/quotes/history/${key}?date=${quoteDate}&adjust=${mode}`
          : `${instrumentPath(key)}?year=${YEAR}&adjust=${mode}&period=${period}${cycleQuery(period)}${period === "day" ? "&historyDays=" + MAX_DAILY_HISTORY : ""}${refresh ? "&refresh=1" : ""}`;
        const payload = await requestData(path, { signal });
        if (version !== selectionVersion) return;
        const data = normalizeData({ [key]: payload })[0];
        if (unadjustedFallback) data.meta = { ...data.meta, factorFallback: true, factorWarning: FACTOR_FALLBACK_NOTE, adjustment: "不复权", adjustmentKey: "none", adjustmentSource: null };
        const first = data.bars.find(bar => bar.date.startsWith(YEAR + "-")), last = data.bars.at(-1);
        if (last) summaries.set(cacheKey, { close: last.c, change: data.meta?.synthetic ? (last.c / 1000 - 1) * 100 : first ? (last.c - first.o) / first.o * 100 : null });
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
      // Cached cards may have been detached while their controls were inert during a cancelled load.
      for (const node of view.children) if (node.inert) node.inert = false;
      syncFullscreenToolbar();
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
      if (isSyntheticKey(key)) syncCycleControls();
      if (unadjustedFallback) showUnadjustedFallback(view);
      loadStatus.textContent = stocks.length + " 只 · 通达信 / Tushare" + (unadjustedFallback ? " · 已按不复权显示" : "");
      return true;
    } catch (error) {
      if (version !== selectionVersion || error.cancelled) return;
      if (!unadjustedFallback && !isIndexKey(key) && mode !== "none" && missingFactorError(error)) {
        adjustment = "none";
        adjustmentSelect.value = "none";
        return selectStock(key, refresh, reveal, preserveMarkerSources, { keepNavigationOpen, quoteDate, unadjustedFallback: true });
      }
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
        return selectStock(key, true, reveal, preserveMarkerSources, { keepNavigationOpen, quoteDate });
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
      if (version === selectionVersion) {
        if (retainedView) for (const node of retainedView.children) node.inert = false;
        app.setAttribute("aria-busy", "false"); tradingSystem?.setLoading(false);
        mountLayoutControls(); stockComparison?.contextChanged(); stockEventMarkers?.contextChanged(refresh); customTimeMarkers?.updateView();
        if (activeView === "comparison") setPageTitle("股票对比 · K线研究台");
        if (isChartFullscreen() && document.activeElement === document.body && !focusChart()) fullscreenToolbar.querySelector("[data-fullscreen-select]").focus({ preventScroll: true });
      }
    }
  }

  function appendIndustryCoverage(information, stock) {
    if (!stock.meta?.synthetic) return;
    const details = document.createElement("details"); details.className = "industry-index-coverage";
    const title = stock.meta.custom ? "自定义指数覆盖详情" : "行业指数覆盖详情";
    const snapshot = stock.meta.custom ? ` · 快照 ${escapeHTML(stock.meta.snapshotAsOf || stock.meta.baselineDate)}` : "";
    details.innerHTML = `<summary>${title} · ${stock.meta.memberTotal}只</summary><p class="section-note">基准日期 ${escapeHTML(stock.meta.baselineDate)}${snapshot} · ${escapeHTML(stock.meta.industryLevel)} · ${escapeHTML(stock.meta.notice)}</p><div class="table-scroll"><table class="market-table"><thead><tr><th>交易日</th><th>有效 / 缺失</th><th>缺失原因</th></tr></thead><tbody>${stock.coverage.map(day => {
      const reasons = day.issues ? day.issues.map(issue => issue.name + "：" + issue.reason).join("；")
        : Object.entries(day.reasons || {}).map(([reason, count]) => `${reason} ${count}只`).join("；");
      return `<tr><td>${escapeHTML(day.date)}</td><td>${day.eligible} / ${day.missing}</td><td>${escapeHTML(reasons || "完整")}</td></tr>`;
    }).join("")}</tbody></table></div>`;
    information.append(details);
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
    const priceUnit = isIndexKey(stock.key) ? "点" : "元";
    if (!bars.length) {
      card.innerHTML = `<header class="stock-heading"><div class="stock-identity"><div class="stock-name"><h2>${escapeHTML(stock.name)}</h2><span class="stock-code">${escapeHTML(stock.code)}</span><span class="stock-list-membership" data-list-membership role="status"></span></div></div></header><section class="state-panel"><h2>${escapeHTML(stock.name)}暂无${period === "day" ? "日线" : YEAR + "年K线"}数据</h2><p>${escapeHTML(stock.meta?.notice || "请更新行情数据，或从左侧选择其他股票。")}</p></section>`;
      const information = document.createElement("div"); information.className = "chart-information-content";
      information.innerHTML = `<h3>${escapeHTML(stock.name)} · ${periodLabel}</h3><p class="section-note" data-stock-industry></p><p class="section-note chart-information-empty">当前股票暂无${periodLabel}行情，无法显示K线与统计详情。</p><p class="section-note">${escapeHTML(stock.meta?.notice || "请更新行情数据，或从左侧选择其他股票。")}</p>`;
      appendIndustryCoverage(information, stock);
      card.syncIndustry = () => { information.querySelector("[data-stock-industry]").textContent = industryStatus(stock.key); };
      const emptyPanel = card.querySelector(".state-panel"); emptyPanel.classList.add("chart-panel");
      card.syncVisibility = () => { card.syncIndustry(); if (activeView !== "comparison") {
        if (isChartFullscreen()) emptyPanel.append(information);
        else document.getElementById("chart-information").replaceChildren(information);
      } };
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
    let displayReferences = [], gapColorSource = null, lastGapColorSpan = null, gapColorReferences = [];
    let regressionStatsKey = null, regressionStats = [];
    const subCache = new Map();
    const subSeriesIsolation = new Map(), subSeriesContexts = new Map();
    let tradingResult = null;
    let tradingDisplay = { points: true, returns: true };
    let lastWindowKey = null, windowSlotStats = new Map(), activeRhythmSlot = null;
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
    const priceGaps = indicators.findPriceGaps(bars, TIMES);
    let recentGaps = [], lastGapLimit = null;
    let activeGapId = null;
    function markerForDate(date) {
      return referenceMarkerForDate(date, period, stock.periodStarts, stock.cycles);
    }
    const candleMetricFields = [["open", "开盘涨跌幅", "o"], ["close", "收盘涨跌幅", "c"],
      ["amplitude", "振幅", null], ["high", "最高幅", "h"], ["low", "最低幅", "l"]];

    card.innerHTML = `
      <header class="stock-heading">
        <div class="stock-title-row">
        <div class="stock-identity"><div class="stock-name"><h2 title="${escapeHTML(stock.name)}">${escapeHTML(stock.name)}</h2><span class="stock-code">${escapeHTML(stock.code)}</span><span class="stock-list-membership" data-list-membership role="status"></span></div><div class="latest ${last.previousClose ? direction(last.c - last.previousClose) : "flat"}" title="截至 ${last.date} ${last.time}"><strong>${last.c.toFixed(2)}</strong><span>${priceUnit}</span>${last.previousClose ? `<b class="latest-change">${signed((last.c / last.previousClose - 1) * 100)}%</b>` : ""}</div></div>
        <div class="candle-metrics" role="group" aria-label="当前K线幅度"><span class="candle-cursor-date" data-candle-cursor-date><span>光标</span><b>—</b></span>${candleMetricFields.map(([key, label]) => `<span class="candle-metric"><span>${label}</span><b class="flat" data-candle-metric="${key}">—</b></span>`).join("")}</div>
        </div>
        <div class="view-switch-mount"></div>
        <div class="stock-heading-actions"><div class="layout-controls-mount"></div><div class="header-utilities-mount"></div></div>
        <div class="regression-summary" data-regression-summary role="group" aria-label="回归线连续区间统计"></div>
        <div class="baseline-span" data-chart-baseline-span hidden aria-label="0轴前后涨跌"></div>
      </header>
      <div class="range-toolbar" role="group" aria-label="日期窗口与缩放操作"><div class="chart-period-options" role="group" aria-label="价格走势周期">${Object.entries(BASE_PERIODS).map(([key, label]) => `<button class="btn chart-period-button" type="button" data-period="${key}" aria-pressed="${key === selectedBasePeriod()}" tabindex="${key === selectedBasePeriod() ? 0 : -1}">${label}</button>`).join("")}</div><div class="range-presets">${rangePresets.filter(days => days < dates.length || days >= 960 && days !== dates.length).map(days => `<button class="btn range-preset" type="button" data-days="${days}" aria-pressed="false" title="显示${days}${rangeUnit}${days > dates.length ? "（本地仅有" + dates.length + rangeUnit + "，显示全部）" : ""}">${days}</button>`).join("")}<button class="btn range-preset" type="button" data-days="${dates.length}" aria-pressed="false" title="全部已载入行情">${["day", "week", "month", "cycle"].includes(period) ? dates.length : "全年"}</button></div><strong class="window-range" aria-live="polite"></strong></div>
      <section class="metrics-grid window-metrics" aria-label="当前日期窗口统计"></section>
      <section class="panel chart-panel" aria-label="K线图表">
        <div class="section-heading chart-heading"><h3>价格走势</h3><div class="chart-main-shortcuts indicator-strip" role="group" aria-label="主图指标（可叠加）">${Object.entries(mainLabels).map(([key, label]) => `<button class="btn" type="button" data-chart-overlay="${key}" aria-pressed="false" title="${escapeHTML(indicators.overlayNames[key] || "纯K线（无叠加）")}">${label}</button>`).join("")}</div><div class="chart-view-actions"><button class="btn chart-background-toggle" type="button" data-chart-backgrounds aria-pressed="${chartSettings.showBackgroundBlocks}" title="显示或隐藏新高新低、量能及副图信号背景和数字">背景色块：${chartSettings.showBackgroundBlocks ? "开" : "关"}</button><button class="btn chart-gap-toggle" type="button" data-chart-gaps aria-pressed="${chartSettings.showGaps}" title="显示或隐藏价格缺口色块、边框和编号">缺口：${chartSettings.showGaps ? "开" : "关"}</button><button class="btn" type="button" data-chart-parameters>参数</button><div class="chart-reference-controls" role="group" aria-label="竖线显示"><button class="btn" type="button" data-chart-references="indices" aria-pressed="false">指数竖线</button><button class="btn" type="button" data-chart-references="industries" aria-pressed="false">行业竖线</button></div><button class="btn sub-pane-expand" type="button" aria-expanded="false" title="加高或恢复副图绘图区">展开副图</button><button class="btn trading-chart-expand" type="button" aria-expanded="false">展开K线</button><details class="chart-key"><summary>图例</summary><div class="chart-legend"><span class="candle-style-legend"></span><span><i class="up-dot"></i>高于昨收</span><span><i class="down-dot"></i>低于昨收</span><span title="按相对昨收的幅度连续加深，20%及以上为最深色"><i class="color-depth-dot"></i>幅度越大越深</span><span><i class="flat-dot"></i>等于昨收 / 缺昨收</span><span><i class="previous-close-dot"></i>每日昨收</span><span><i class="gap-dot gap-up-dot"></i>向上跳空</span><span><i class="gap-dot gap-down-dot"></i>向下跳空</span><span title="涨跌幅条件达标时按当日涨跌幅着色，幅度越大越深；多来源优先涨跌幅达标来源"><i class="reference-marker-dot"></i>指数涨跌触发 · 红涨绿跌</span><span title="仅振幅达标时按来源指数当天涨跌分色：橙涨、蓝跌、紫色平盘；振幅越大越深，多来源取最大振幅"><i class="reference-amplitude-dot"></i>仅振幅触发 · 橙涨蓝跌</span><span><i class="reference-amplitude-flat-dot"></i>振幅触发 · 平盘</span></div></details></div></div>
        <div class="chart-playback" role="group" aria-label="K线自动播放"><button class="btn" type="button" data-playback-toggle aria-pressed="false">自动播放</button><button class="btn" type="button" data-playback-restart title="从当前窗口第一根可见K线重新播放">从头播放</button><label>速度<select data-playback-speed aria-label="自动播放速度">${PLAYBACK_SPEEDS.map(speed => `<option value="${speed}">${speed}根/秒</option>`).join("")}</select></label><span data-playback-status role="status" aria-live="polite">逐根播放已显示时段</span></div>
        <div class="indicator-legend" aria-label="叠加指标图例" hidden></div>
        <div class="record-legend" aria-label="新高新低与量能背景图例" hidden></div><p class="period-notice section-note" ${stock.meta?.factorWarning || stock.meta?.periodNotice || stock.meta?.historyNotice || (period === "day" && dates.length < 480) ? "" : "hidden"}>${escapeHTML([stock.meta?.factorWarning, stock.meta?.periodNotice || stock.meta?.historyNotice || (period === "day" && dates.length < 480 ? "本地历史不足480日，显示已有" + dates.length + "个交易日。" : "")].filter(Boolean).join(" "))}</p>
        <div class="chart-statistics-summary" data-chart-statistics-summary aria-label="当前K线统计信息" hidden></div>
        <div class="sub-pane-switches" role="group" aria-label="副图显隐（Alt+1～9）"></div><div class="chart-wrap"><div class="chart-scroll" tabindex="0" role="group" aria-label="左右方向键移动K线游标，Ctrl或Command加左右键快移10根，再加Shift快移50根；Ctrl或Command加Home和End定位首末K线；方括号切换同一时段的前后交易日；Shift加左右键平移日期窗口" aria-keyshortcuts="ArrowLeft ArrowRight Control+ArrowLeft Control+ArrowRight Meta+ArrowLeft Meta+ArrowRight Control+Shift+ArrowLeft Control+Shift+ArrowRight Meta+Shift+ArrowLeft Meta+Shift+ArrowRight Control+Home Control+End Meta+Home Meta+End [ ] Shift+ArrowLeft Shift+ArrowRight Escape"><svg class="chart-svg" viewBox="0 0 1200 600" role="img" aria-label="${escapeHTML(stock.name)}${periodLabel}K线与成交量"></svg><div class="main-pane-resize" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="主图高度" title="上下拖拽调整主图高度，双击或按 Esc 恢复自动"></div></div><div class="sub-chart-toolbar indicator-strip" role="group" aria-label="副图指标">${Object.entries(subLabels).map(([key, label]) => `<button class="btn" type="button" data-chart-sub="${key}" aria-pressed="false" title="${escapeHTML(indicators.subNames[key])}">${label}</button>`).join("")}</div><div class="tooltip"></div></div>
        <div class="sub-indicator-legend indicator-legend" aria-label="副图指标图例">
          <div class="sub-legend-heading"><b class="sub-legend-title"></b><span class="sub-legend-date"></span><div class="sub-legend-actions">
            <button type="button" class="btn sub-parameter-edit" title="设置当前副图参数（Alt+S）" aria-keyshortcuts="Alt+S">参数</button>
            <button type="button" class="btn sub-reference-toggle" aria-pressed="true">参考线</button>
            <button type="button" class="btn sub-state-toggle" aria-pressed="true">状态提示</button></div></div>
          <div class="sub-legend-values"></div><p class="sub-legend-states"></p>
          <details class="sub-legend-statistics"><summary>窗口与样本统计</summary><div class="sub-legend-statistics-body"></div></details>
        </div>
        <p class="gap-location" role="status" hidden></p>
        <p class="chart-help">←/→游标 · ↑/↓缩放 · PgUp/PgDn切股 · 1–8切换周期 · ?帮助</p>
        <div class="timeline"><span>${first.date}</span><input class="date-slider" type="range" min="0" max="${maxStart}" step="1" value="${windowStart}" aria-label="日期窗口" ${maxStart ? "" : "disabled"}><span>${last.date}</span></div>
        <div class="chart-navigation"><div class="window-actions"><button class="btn first-window" type="button">最早</button><button class="btn previous-window" type="button" title="前移10${rangeUnit}">← 前移</button><button class="btn next-window" type="button" title="后移10${rangeUnit}">后移 →</button><button class="btn latest-window" type="button">最新</button></div><div class="zoom-actions"><span class="zoom-size"></span><button class="btn zoom-out" type="button" aria-label="缩小图表" title="增加显示天数">－</button><button class="btn zoom-in" type="button" aria-label="放大图表" title="减少显示天数">＋</button><button class="btn reset-zoom" type="button" title="恢复最近${defaultWindowDays}${rangeUnit}">重置</button><button class="btn chart-fullscreen" type="button">全屏</button></div></div>
        <details class="slot-filter ${TIMES.length > 8 ? "extended-slots" : ""}"><summary>时段筛选 · ${TIMES.length}个时段（可多选）</summary><div class="controls"><div class="control-heading"><span>显示时段 <span class="visible-count" aria-live="polite"></span></span><div class="control-actions"><button class="btn show-all" type="button">全部显示</button><button class="btn hide-all" type="button">全部隐藏</button></div></div><div class="slot-panel" aria-label="时段筛选"></div></div></details>
      </section>
      <section class="panel slot-rhythm-panel" data-slot-rhythm-panel aria-label="交易节奏"${TIMES.length <= 1 ? " hidden" : ""}>
        <div class="section-heading slot-rhythm-heading">
          <div><h3>交易节奏</h3><p class="section-note">当前日期窗口各${escapeHTML(periodLabel)}时段均值 · 点击时段卡片联动图表筛选与定位</p></div>
          <div class="slot-rhythm-actions">
            <span class="badge" data-rhythm-scope-badge></span>
            <button class="btn" type="button" data-rhythm-reset hidden>恢复全部时段</button>
            <button class="text-button" type="button" data-rhythm-open-table>完整时段表 ›</button>
          </div>
        </div>
        <div class="slot-rhythm ${TIMES.length > 8 ? "is-extended" : ""}" data-slot-rhythm role="list" aria-label="各时段交易节奏"></div>
        <div class="slot-rhythm-detail-bar" data-slot-rhythm-detail hidden aria-live="polite"></div>
      </section>
      <details class="analysis-section" aria-label="窗口分析"><summary>窗口分析 <span>每日分布 · 价格缺口 · 时段统计</span></summary>
      <div class="analysis-tabs" role="tablist" aria-label="窗口分析类型" aria-keyshortcuts="Alt+P Alt+Shift+P" title="切换窗口分析（Alt+P / Alt+Shift+P）">${[["daily", "每日涨跌"], ["gaps", "价格缺口"], ["slots", "时段统计"]].map(([key, label]) => `<button class="btn analysis-tab" type="button" id="analysis-tab-${stock.key}-${key}" data-analysis="${key}" role="tab" aria-selected="${key === "daily"}" aria-controls="analysis-panel-${stock.key}-${key}" tabindex="${key === "daily" ? 0 : -1}">${label}</button>`).join("")}</div>
      <section class="panel daily-return-panel analysis-panel" id="analysis-panel-${stock.key}-daily" role="tabpanel" aria-labelledby="analysis-tab-${stock.key}-daily" tabindex="0" data-analysis="daily"></section>
      <section class="panel gap-panel analysis-panel" id="analysis-panel-${stock.key}-gaps" role="tabpanel" aria-labelledby="analysis-tab-${stock.key}-gaps" tabindex="0" data-analysis="gaps" hidden>
        <div class="section-heading"><h3><span class="gap-heading">最近20个价格缺口</span> <span class="badge gap-count"></span></h3><label class="chart-gap-limit-control">缺口数量<select class="chart-gap-limit" aria-label="缺口显示数量">${gapLimitOptions}</select></label><span class="section-note gap-as-of"></span></div>
        <p class="gap-empty" hidden>当前窗口未发现价格缺口。</p>
        <div class="table-scroll gap-table-wrap"><table aria-label="最近价格缺口"><thead><tr><th scope="col">发生时间</th><th scope="col">方向</th><th scope="col">缺口区间 / 元</th><th scope="col">幅度 / 元（%）</th><th scope="col">回补状态</th><th scope="col">操作</th></tr></thead><tbody class="gap-rows"></tbody></table></div>
        <details class="stat-method"><summary>缺口识别口径</summary><p>按原始相邻${periodLabel}K线识别：本根最低价高于前根最高价为向上缺口；本根最高价低于前根最低价为向下缺口。边界相等不计入；已知缺失时段之间不作比较。当前窗口内按发生时间倒序显示，可选择最近5、10、20、50个或全部，默认20个；图中缺口与列表数量同步。缺口开关独立控制图中阴影、边框和编号，列表继续显示；隐藏时段不影响识别。</p><p>幅度以相邻前根的缺口边界价格为基准。后续最低价触及向上缺口下沿，或最高价触及向下缺口上沿，记为已回补；只进入部分价格区间记为部分回补。状态截至当前窗口末根K线，图中阴影从缺口出现延伸至首次完全回补或窗口末尾。行情为不复权时，除权除息也可能产生价格缺口。</p></details>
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
    const rhythmPanel = card.querySelector("[data-slot-rhythm-panel]");
    const rhythmList = rhythmPanel.querySelector("[data-slot-rhythm]");
    const rhythmDetailBar = rhythmPanel.querySelector("[data-slot-rhythm-detail]");
    const rhythmScopeBadge = rhythmPanel.querySelector("[data-rhythm-scope-badge]");
    const rhythmResetButton = rhythmPanel.querySelector("[data-rhythm-reset]");
    function renderRhythm(slotStats = windowSlotStats) {
      if (TIMES.length <= 1) return;
      const maxSlotReturn = Math.max(0, ...TIMES.map(time => Math.abs(slotStats.get(time)?.avgReturn || 0)));
      rhythmList.innerHTML = TIMES.map(time => {
        const s = slotStats.get(time) || { count: 0, up: 0, down: 0, flat: 0, upRate: null, avgReturn: null, avgAmplitude: null, avgVolume: null };
        const tone = heatTone(s.avgReturn, maxSlotReturn), active = activeRhythmSlot === time;
        const rateWidth = s.upRate === null ? 0 : Math.max(0, Math.min(100, s.upRate)).toFixed(1);
        const phase = period === "30" && SLOT_PHASES[time] ? `<small>${SLOT_PHASES[time]}</small>` : "";
        return `<button type="button" class="slot-rhythm-card ${tone} ${selected.has(time) ? "" : "is-muted"} ${active ? "is-active" : ""}" role="listitem" data-rhythm-slot="${time}" aria-pressed="${active}" aria-label="${slotRange(time, period)}，平均涨跌幅 ${s.avgReturn === null ? "无样本" : signed(s.avgReturn) + "%"}，上涨占比 ${percent(s.upRate)}，${s.count}根K线"><span class="slot-rhythm-time">${slotRange(time, period)}${phase}</span><strong>${s.avgReturn === null ? "—" : signed(s.avgReturn) + "%"}</strong><span class="slot-rhythm-detail">${s.count} 根 · ${percent(s.upRate)} 上涨</span><span class="slot-rhythm-track" aria-hidden="true"><i style="width:${rateWidth}%"></i></span></button>`;
      }).join("");
      rhythmScopeBadge.textContent = selected.size === TIMES.length ? `全部 ${TIMES.length} 时段` : selected.size === 1 ? `仅看 ${[...selected][0]}` : `已显示 ${selected.size} / ${TIMES.length} 时段`;
      rhythmResetButton.hidden = selected.size === TIMES.length;
      if (!activeRhythmSlot || !slotStats.has(activeRhythmSlot)) {
        rhythmDetailBar.hidden = true;
        rhythmDetailBar.innerHTML = "";
        return;
      }
      const s = slotStats.get(activeRhythmSlot), soloed = selected.size === 1 && selected.has(activeRhythmSlot);
      const shown = selected.has(activeRhythmSlot), hasBars = windowBars.some(b => b.time === activeRhythmSlot);
      rhythmDetailBar.hidden = false;
      rhythmDetailBar.innerHTML = `
        <div class="slot-rhythm-detail-head">
          <strong>${slotRange(activeRhythmSlot, period)}</strong>
          <span>${period === "30" && SLOT_PHASES[activeRhythmSlot] ? SLOT_PHASES[activeRhythmSlot] + " · " : ""}${s.count} 根样本</span>
        </div>
        <div class="slot-rhythm-detail-metrics">
          <span>平均涨跌 <b class="${direction(s.avgReturn)}">${s.avgReturn === null ? "—" : signed(s.avgReturn) + "%"}</b></span>
          <span>上涨占比 <b>${percent(s.upRate)}</b> <small>(涨 ${s.up} / 跌 ${s.down} / 平 ${s.flat})</small></span>
          <span>平均振幅 <b>${percent(s.avgAmplitude)}</b></span>
          <span>平均成交量 <b>${s.avgVolume === null ? "—" : fmtVol(s.avgVolume)}</b></span>
        </div>
        <div class="slot-rhythm-detail-actions">
          <button type="button" class="btn primary" data-rhythm-solo="${activeRhythmSlot}">${soloed ? "恢复全部时段" : "仅看此时段"}</button>
          <button type="button" class="btn" data-rhythm-toggle="${activeRhythmSlot}">${shown ? "隐藏此时段" : "显示此时段"}</button>
          <button type="button" class="btn" data-rhythm-locate="${activeRhythmSlot}" ${hasBars ? "" : "disabled"}>定位最新K线</button>
        </div>`;
    }
    rhythmPanel.addEventListener("click", event => {
      const slotBtn = event.target.closest("[data-rhythm-slot]");
      if (slotBtn) {
        const slot = slotBtn.dataset.rhythmSlot;
        activeRhythmSlot = activeRhythmSlot === slot ? null : slot;
        renderRhythm();
        rhythmList.querySelector(`[data-rhythm-slot="${slot}"]`)?.focus({ preventScroll: true });
        return;
      }
      const soloBtn = event.target.closest("[data-rhythm-solo]");
      if (soloBtn) {
        const slot = soloBtn.dataset.rhythmSolo;
        if (selected.size === 1 && selected.has(slot)) { for (const time of TIMES) selected.add(time); }
        else { selected.clear(); selected.add(slot); }
        scheduleRender();
        return;
      }
      const toggleBtn = event.target.closest("[data-rhythm-toggle]");
      if (toggleBtn) {
        const slot = toggleBtn.dataset.rhythmToggle;
        if (selected.has(slot)) selected.delete(slot); else selected.add(slot);
        scheduleRender();
        return;
      }
      const locateBtn = event.target.closest("[data-rhythm-locate]");
      if (locateBtn) {
        const slot = locateBtn.dataset.rhythmLocate;
        if (!selected.has(slot)) { selected.add(slot); render(); }
        const target = [...windowBars].reverse().find(bar => bar.time === slot);
        if (target) pinCursor(target);
        return;
      }
      if (event.target.closest("[data-rhythm-reset]")) {
        for (const time of TIMES) selected.add(time);
        scheduleRender();
        return;
      }
      if (event.target.closest("[data-rhythm-open-table]")) {
        card.querySelector(".analysis-section").open = true;
        activateAnalysis("slots");
        card.querySelector(`#analysis-panel-${stock.key}-slots`)?.scrollIntoView({ block: "nearest" });
      }
    });
    rhythmList.addEventListener("keydown", event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape" && activeRhythmSlot) {
        event.preventDefault();
        const focusedSlot = event.target.closest("[data-rhythm-slot]")?.dataset.rhythmSlot || activeRhythmSlot;
        activeRhythmSlot = null;
        renderRhythm();
        rhythmList.querySelector(`[data-rhythm-slot="${focusedSlot}"]`)?.focus({ preventScroll: true });
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const cards = [...rhythmList.querySelectorAll("[data-rhythm-slot]")];
      const idx = cards.indexOf(event.target.closest("[data-rhythm-slot]"));
      if (idx < 0 || !cards.length) return;
      event.preventDefault();
      cards[(idx + cards.length + (event.key === "ArrowLeft" ? -1 : 1)) % cards.length].focus({ preventScroll: true });
    });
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
      allHistory: ["week", "month"].includes(period), baselineDate: isIndustrySyntheticKey(stock.key) ? industryBaselineDate : null, refresh, esc: escapeHTML });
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
    appendIndustryCoverage(information, stock);
    const baselineStatsRoot = document.createElement("section"); baselineStatsRoot.className = "comparison-baseline-stats"; baselineStatsRoot.hidden = true;
    information.append(baselineStatsRoot);
    const baselineStatistics = window.createComparisonBaselineStats({ root: baselineStatsRoot, escapeHTML, store: baselineStatsStore, topRoot: card.querySelector("[data-chart-baseline-span]") });
    baselineStatistics.select(stock.key);
    const statisticsNote = information.querySelector("[data-chart-statistics-status]");
    const informationHint = document.createElement("p"); informationHint.className = "section-note chart-information-empty";
    informationHint.textContent = "将鼠标移到K线上查看详情；点击K线或使用方向键可固定信息，按Esc取消。";
    tip.setAttribute("aria-label", "当前K线详情");
    const subInformation = document.createElement("div"); subInformation.className = "sub-information-groups";
    const priceLevelInformation = document.createElement("section"); priceLevelInformation.className = "price-level-information";
    priceLevelInformation.setAttribute("aria-label", "关键价位");
    information.append(statisticsSummary, priceLevelInformation, informationHint, tip, subInformation);
    const priceLevelCalculator = indicators.createPriceLevelCalculator(bars, { times: TIMES, period, calendar: stock.calendar });
    const wholeStatistics = new Map();
    let industryPaused = true;
    const industryBreadth = window.KlineIndustryBreadth.create({ request: requestData, onChange: () => {
      if (app.querySelector(".stock-view") === card) scheduleRender();
    } });
    function syncIndustry(refreshIndustry = false) {
      information.querySelector("[data-stock-industry]").textContent = industryStatus(stock.key);
      const visible = chartSettings.subPanes.some(pane => pane.visible && isIndustryThresholdPane(pane.subIndicator));
      const group = groupsState === "ready" && !groupWarnings.industry?.length ? industryForStock(stock.key) : null;
      const active = !industryPaused && app.querySelector(".stock-view") === card;
      const context = visible && group && active ? { stock: stock.key, period, cycleContext: stock.cycleContext, adjust: stock.meta.adjustmentKey || cacheKey.split(":")[1],
        start: bars[0].date + " " + bars[0].time, end: bars.at(-1).date + " " + bars.at(-1).time,
        industry: group.id, industryName: group.name, members: group.codes } : null;
      industryBreadth.sync(context, visible ? industryStatus(stock.key) : "", refreshIndustry);
    }
    card.syncIndustry = () => { syncIndustry(); syncListBreadth(); };
    function industryPriceScope() {
      const group = !isIndexKey(stock.key) && groupsState === "ready" && !groupWarnings.industry?.length ? industryForStock(stock.key) : null;
      if (!group) return { codes: [], label: isIndexKey(stock.key) ? "当前对象为指数，行业涨跌幅统计仅适用于股票。" : industryStatus(stock.key) };
      const codes = [...new Set(group.codes)].sort();
      return { codes, label: `${group.name} · 当前成员 ${codes.length}只 · 包含当前股票 · 历史使用当前成员` };
    }
    const listTimeline = bars.map(bar => bar.date + " " + bar.time);
    let listSyncStamp = null;
    const listBreadth = window.KlineListBreadth.create({ request: requestData, onChange: () => {
      if (!industryPaused && app.querySelector(".stock-view") === card) scheduleRender();
    } });
    function syncListBreadth(refresh = false) {
      const active = !industryPaused && app.querySelector(".stock-view") === card;
      if (!active) { listBreadth.stop(); listSyncStamp = null; return; }
      const baseline = getDateWindow().labelStart?.slice(0, 10);
      if (baseline && baseline <= closedBaselineLimit()) {
        let next = chartSettings;
        chartSettings.subPanes.forEach((pane, index) => {
          const stats = pane.subIndicator === "listThreshold" ? pane.listThresholdStats : pane.listPriceStats;
          if (pane.visible && (pane.subIndicator === "listBaseline" || (isPriceStatsPane(pane.subIndicator) || pane.subIndicator === "listThreshold") && stats.comparisonMode === "fixed") && !pane.listBaselineDate) next = indicators.updateSubPane(next, index + 1, { listBaselineDate: baseline });
        });
        if (next !== chartSettings) applyChartSettings(next, false, "基准日期已设为当前窗口首日 " + baseline);
      }
      if (!refresh && listSyncStamp?.panes === chartSettings.subPanes && listSyncStamp.scope === listBreadthScopeRevision
        && listSyncStamp.groups === groupsVersion && listSyncStamp.groupsState === groupsState) return;
      listSyncStamp = { panes: chartSettings.subPanes, scope: listBreadthScopeRevision, groups: groupsVersion, groupsState };
      const industryScope = industryPriceScope();
      const panes = chartSettings.subPanes.flatMap((pane, index) => {
        if (!pane.visible || !isListBreadthPane(pane.subIndicator)) return [];
        const date = pane.listBaselineDate;
        const thresholdStats = pane.subIndicator === "listThreshold", priceStats = isPriceStatsPane(pane.subIndicator) || thresholdStats;
        const stats = thresholdStats ? pane.listThresholdStats : pane.listPriceStats;
        const scope = pane.subIndicator === "industryPriceChange" ? industryScope : listBreadthScope;
        const message = !scope.codes.length ? pane.subIndicator === "industryPriceChange" ? scope.label : "当前列表无股票，指数不计入股票数量。"
          : (pane.subIndicator === "listBaseline" || priceStats && stats.comparisonMode === "fixed") && (!date || date > closedBaselineLimit()) ? "请选择已收盘的基准日期。" : "";
        const macd = pane.subIndicator === "listMacd" ? indicatorParameters.resolveParameters(pane, period).macd : null;
        const context = message ? null : { kind: thresholdStats ? "threshold" : priceStats ? isChangeStatsPane(pane.subIndicator) ? "change" : "amplitude" : pane.subIndicator === "listBaseline" ? "baseline" : "macd",
          codes: scope.codes, period, adjust: stock.meta?.adjustmentKey || cacheKey.split(":")[1],
          cycleContext: stock.cycleContext, start: listTimeline[0], end: listTimeline.at(-1), timeline: listTimeline,
          ...(priceStats ? { comparisonMode: stats.comparisonMode,
            ...(thresholdStats ? { metric: stats.metric, thresholds: stats[stats.metric] } : { threshold: stats[isChangeStatsPane(pane.subIndicator) ? "changeThreshold" : "amplitudeThreshold"] }), reference: stock.key,
            ...(stats.comparisonMode === "fixed" ? { baselineDate: date } : { windows: stats.windows }) }
            : pane.subIndicator === "listBaseline" ? { baselineDate: date } : { parameters: period === "day"
            ? { dailyParameters: { macd }, priceSources: chartSettings.priceSources } : { periodOverrides: { [period]: { macd } }, priceSources: chartSettings.priceSources } }) };
        return [{ number: index + 1, context, message }];
      });
      listBreadth.sync(panes, refresh);
    }
    card.syncListBreadth = syncListBreadth;
    function mountInformation() {
      information.querySelector("[data-stock-industry]").textContent = industryStatus(stock.key);
      if (activeView === "comparison") return;
      if (isChartFullscreen()) chartPanel.append(information);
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
      }).join("") + '<span title="其他指数竖线底部显示代表指数名称；缺少名称时显示沪／深／北及六位代码。悬停K线查看完整来源及择优依据">其他指数：名称 / 市场代码</span>' : "");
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
      syncRegressionSummary(bar);
      const baseline = bar && (longPeriod ? bar.previousPeriodClose : bar.previousClose);
      const baselineDate = bar && (longPeriod ? bar.previousPeriodCloseDate : bar.previousCloseDate);
      const validBaseline = Number.isFinite(baseline) && baseline > 0;
      candleMetrics.dataset.candleAt = bar ? bar.date + " " + bar.time : "";
      const cursorDate = candleMetrics.querySelector("[data-candle-cursor-date] b");
      if (cursorDate) cursorDate.textContent = bar ? bar.date + " " + bar.time : "—";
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
      if (card.parentElement === app) setPageTitle();
    }
    function syncRegressionSummary(bar) {
      const root = card.querySelector("[data-regression-summary]");
      const p = indicatorParameters.resolveParameters(chartSettings, period);
      const lines = indicatorParameters.regressionLines(chartSettings, p);
      const key = JSON.stringify(lines);
      if (regressionStatsKey !== key) {
        regressionStats = lines.map(line => ({ ...line, rows: indicators.regressionRunStats(bars,
          indicators.regression(indicatorParameters.priceValues(bars, chartSettings, "regression", line.role), line.period)) }));
        regressionStatsKey = key;
      }
      root.dataset.regressionAt = bar ? bar.date + " " + bar.time : "";
      root.innerHTML = regressionStats.map(line => {
        const stats = bar && line.rows[bar.i];
        const count = !stats ? "—" : !stats.direction ? "贴线 · 0" + (longPeriod ? rangeUnit : "天")
          : "连续线" + (stats.direction > 0 ? "上 " : "下 ") + (longPeriod ? stats.count + rangeUnit : stats.days + "天")
            + (period !== "day" && !longPeriod ? " / " + stats.count + "根" : "");
        const detail = !bar ? "当前窗口没有可见K线" : !stats ? "历史不足或价格缺失" : !stats.direction ? "收盘价等于回归线，连续区间中断"
          : `${bars[stats.startIndex].date} ${bars[stats.startIndex].time} — ${bar.date} ${bar.time} · ${stats.count}根K线`;
        const title = `收盘价与回归${line.period}（${indicatorParameters.priceNames[line.source]}）比较；${detail}。按全部已加载K线回溯，贴线、反向或缺失中断；时段显隐不改变连续区间。涨跌幅 =（末根收盘 / 首根开盘 − 1）×100%；振幅 =（区间最高 − 区间最低）/ 首根开盘 ×100%。`;
        return `<span class="regression-run" data-regression-line="${line.index + 1}" data-regression-period="${line.period}" data-regression-direction="${stats?.direction ?? ""}" data-regression-count="${stats?.count ?? ""}" title="${escapeHTML(title)}"><span class="regression-run-label">回归${line.period} · ${indicatorParameters.priceNames[line.source]}</span><b class="${direction(stats?.direction)}" data-regression-run-count>${count}</b><span>涨跌幅 <b class="${direction(stats?.changePct)}" data-regression-run-change>${stats?.changePct == null ? "—" : signed(stats.changePct) + "%"}</b></span><span>振幅 <b data-regression-run-amplitude>${stats?.amplitudePct == null ? "—" : percent(stats.amplitudePct)}</b></span></span>`;
      }).join("");
    }
    syncReferenceControls();
    let visibleSubSelection = null, visibleOverlaySelection = [];
    bindIndicatorStrips(card);
    const fullscreenButton = card.querySelector(".chart-fullscreen");
    fullscreenButton.disabled = typeof chartFullscreenRoot.requestFullscreen !== "function";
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
      if (button.hasAttribute("data-chart-gaps")) applyChartSettings({ ...chartSettings, showGaps: !chartSettings.showGaps });
      if (button.hasAttribute("data-chart-parameters")) openParameters();
      if (button.hasAttribute("data-zigzag-edit")) openParameters(false, false, "zigzag");
      if (button.hasAttribute("data-chart-statistics")) chartStatisticsMarkers.setEnabled(!chartStatisticsMarkers.getSettings().enabled);
      if (button.hasAttribute("data-chart-references")) {
        const group = button.dataset.chartReferences;
        chartMarkers.setVisibility({ [group]: !chartMarkers.getSettings().visibility[group] });
      }
      if (button.matches(".trading-chart-expand")) { tradingChartExpanded = !tradingChartExpanded; scheduleRender(); queuePreferenceSave(); }
      if (button.matches(".sub-pane-expand")) { subPaneExpanded = !subPaneExpanded; scheduleRender(); queuePreferenceSave(); }
      if (button.matches(".chart-fullscreen")) toggleChartFullscreen(fullscreenButton);
      if (event.detail > 0 && (button.dataset.chartOverlay || button.dataset.chartSub || button.hasAttribute("data-chart-backgrounds") || button.hasAttribute("data-chart-gaps"))) focusChart(button);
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
    let cursorBarIndex = null, cursorKeyboard = false, closeGroup = null, closeGeometry = null, priceLevelGroup = null;
    let cursorTradeIds = [];
    const playbackControls = card.querySelector(".chart-playback");
    const playbackButton = playbackControls.querySelector("[data-playback-toggle]");
    const playbackRestart = playbackControls.querySelector("[data-playback-restart]");
    const playbackSpeedSelect = playbackControls.querySelector("[data-playback-speed]");
    let playbackTimer = null, playbackGeneration = 0, playbackStarted = false, playbackEnded = false;
    let playbackSlots = null, playableBars = [], playbackPositions = new Map();
    function getPlayableBars() {
      const nextSlots = TIMES.filter(time => selected.has(time)).join(",");
      if (nextSlots !== playbackSlots) {
        playbackSlots = nextSlots;
        playableBars = bars.filter(bar => selected.has(bar.time));
        playbackPositions = new Map(playableBars.map((bar, index) => [bar.i, index]));
      }
      return playableBars;
    }
    function syncPlaybackControls() {
      const timeline = getPlayableBars(), index = playbackPositions.get(cursorBarIndex);
      const playing = playbackTimer !== null;
      playbackControls.dataset.playing = String(playing);
      playbackButton.setAttribute("aria-pressed", String(playing));
      playbackButton.textContent = playing ? "暂停播放" : playbackEnded ? "重新播放" : playbackStarted ? "继续播放" : "自动播放";
      playbackButton.disabled = playbackRestart.disabled = !timeline.length;
      playbackSpeedSelect.value = String(playbackSpeed);
      const bar = index === undefined ? null : timeline[index];
      playbackControls.querySelector("[data-playback-status]").textContent = !timeline.length ? "无可播放K线，请显示时段"
        : (playing ? "播放中" : playbackEnded ? "播放完成" : playbackStarted ? "已暂停" : "逐根播放已显示时段")
          + (bar && playbackStarted ? ` · ${index + 1}/${timeline.length}根 · ${bar.date} ${bar.time}` : "");
    }
    function stopPlayback(ended = false) {
      if (playbackTimer !== null) clearInterval(playbackTimer);
      playbackTimer = null; ++playbackGeneration;
      playbackEnded = ended;
      syncPlaybackControls();
    }
    function schedulePlayback() {
      if (playbackTimer !== null) clearInterval(playbackTimer);
      const generation = ++playbackGeneration;
      playbackTimer = setInterval(() => {
        if (generation !== playbackGeneration) return;
        if (app.querySelector(".stock-view") !== card || !isChartView() || app.getAttribute("aria-busy") === "true"
            || document.visibilityState === "hidden" || document.querySelector("dialog[open]") || mobileSidebar) {
          stopPlayback(); return;
        }
        if (renderFrame !== null) render();
        const timeline = getPlayableBars(), index = playbackPositions.get(cursorBarIndex);
        const bar = index === undefined ? null : timeline[index + 1];
        if (!bar) { stopPlayback(index !== undefined && timeline.length > 0); return; }
        pinCursor(bar, false);
        if (index + 1 === timeline.length - 1) stopPlayback(true);
        else syncPlaybackControls();
      }, 1000 / playbackSpeed);
      syncPlaybackControls();
    }
    function startPlayback(restart = false) {
      if (app.querySelector(".stock-view") !== card || !isChartView() || app.getAttribute("aria-busy") === "true"
          || document.visibilityState === "hidden" || document.querySelector("dialog[open]") || mobileSidebar) return;
      if (renderFrame !== null) render();
      const timeline = getPlayableBars(); if (!timeline.length) return;
      const retained = dateCursor?.getAttribute("display") === "inline" ? playbackPositions.get(cursorBarIndex) : undefined;
      const visible = windowBars.find(bar => selected.has(bar.time));
      const bar = !restart && !playbackEnded && retained !== undefined && retained < timeline.length - 1
        && windowDates.includes(barKey(timeline[retained])) ? timeline[retained] : visible || timeline[0];
      playbackStarted = true; playbackEnded = false;
      pinCursor(bar, false);
      if (bar.i === timeline.at(-1).i) stopPlayback(true); else schedulePlayback();
    }
    playbackButton.addEventListener("click", () => { if (playbackTimer === null) startPlayback(); else stopPlayback(); });
    playbackRestart.addEventListener("click", () => startPlayback(true));
    playbackSpeedSelect.addEventListener("change", () => {
      const speed = Number(playbackSpeedSelect.value);
      if (!PLAYBACK_SPEEDS.includes(speed)) { syncPlaybackControls(); return; }
      playbackSpeed = speed;
      try { localStorage.setItem(PLAYBACK_SPEED_KEY, String(speed)); } catch { /* Playback works without stored preferences. */ }
      if (playbackTimer !== null) schedulePlayback(); else syncPlaybackControls();
    });
    for (const type of ["pointerdown", "click", "wheel", "input", "keydown"]) card.addEventListener(type, event => {
      if (event.target.closest(".chart-playback, .chart-fullscreen")) return;
      if (type === "keydown" && ["Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      if (playbackTimer !== null) stopPlayback();
    }, true);
    const pauseHiddenPlayback = () => { if (document.visibilityState === "hidden") stopPlayback(); };
    const pausePagePlayback = () => stopPlayback();
    document.addEventListener("visibilitychange", pauseHiddenPlayback);
    window.addEventListener("pagehide", pausePagePlayback);
    card.stopPlayback = () => stopPlayback();
    const subLegendTemplate = card.querySelector(".sub-indicator-legend");
    const subLegends = document.createElement("div"); subLegends.className = "sub-indicator-legends";
    subLegendTemplate.replaceWith(subLegends);
    const subPaneHeaders = document.createElement("div"); subPaneHeaders.className = "sub-pane-headers";
    plot.appendChild(subPaneHeaders);
    function subPaneTitle(number, sub) {
      return (number === chartSettings.activeSubPane ? "正在编辑副图 " : "副图 ") + number + " · "
        + (["bodyChange", "changeAmplitude"].includes(sub.id) ? sub.name : subLabels[sub.id] || indicators.subNames[sub.id]) + (sub.unit ? " / " + sub.unit : "");
    }
    function layoutSubPaneHeaders(width, left, right, top, priceHeight, subHeight) {
      const scale = Math.min(1, (plot.getBoundingClientRect().width || width) / width);
      const layouts = new Map();
      let nextTop = top + priceHeight, extraHeight = 0;
      for (const { number, sub } of displaySubs) {
        const headerInset = layouts.size ? 8 : 22;
        let headerHeight = 42, header = subPaneHeaders.querySelector(`[data-sub-pane="${number}"]`);
        if (hasSubSeriesLegend(sub)) {
          if (!header) {
            header = document.createElement("div"); header.className = "sub-pane-header"; header.dataset.subPane = number;
            const information = document.createElement("div"); information.className = "sub-pane-header-information";
            const title = document.createElement("button"); title.type = "button";
            title.className = "text-button sub-pane-header-title"; title.dataset.editSubPane = number;
            title.dataset.subIndicator = sub.id; information.append(title);
            const values = document.createElement("div"); values.className = "sub-pane-header-values";
            information.append(values); header.append(information);
            const following = [...subPaneHeaders.children].find(node => Number(node.dataset.subPane) > number);
            subPaneHeaders.insertBefore(header, following || null);
          }
          const title = header.querySelector(".sub-pane-header-title");
          title.dataset.subIndicator = sub.id;
          title.textContent = subPaneTitle(number, sub); title.setAttribute("aria-label", title.textContent);
          header.style.left = left * scale + "px"; header.style.width = (width - left - right) * scale + "px";
          updateSubSeriesLegend(header, number, sub);
          const cursor = (cursorKeyboard || dateCursor?.getAttribute("display") === "inline") && bars[cursorBarIndex];
          updateSubPaneHeaderReadings(header, sub, cursor && windowBars.includes(cursor) && selected.has(cursor.time)
            ? cursor : windowBars.findLast(bar => selected.has(bar.time)));
          // Measure native buttons before placing any pane, including wrapped mobile rows.
          headerHeight = Math.max(42, Math.ceil(header.scrollHeight / scale) + headerInset + 8);
        } else header?.remove();
        layouts.set(number, { top: nextTop + headerHeight, header, headerTop: nextTop + headerInset, headerHeight });
        extraHeight += headerHeight - 42; nextTop += headerHeight + subHeight;
      }
      for (const header of [...subPaneHeaders.children]) if (!layouts.get(Number(header.dataset.subPane))?.header) header.remove();
      return { layouts, extraHeight, scale };
    }
    function updateSubPaneHeaderReadings(header, sub, bar) {
      const series = subLegendSeries(sub);
      const readings = bar ? subReadings(bar, sub) : [];
      const values = header.querySelector(".sub-pane-header-values");
      values.innerHTML = series.map(row => {
        const reading = readings.find(item => item.key === row.key);
        const value = formatSubValue(reading?.value, reading?.unit || sub.unit, reading?.unsigned, sub.id), missing = reading?.missing || "";
        const label = sub.id === "rangeReturn" && row !== sub.dailyHistogram ? row.label.replace(/涨幅$/, "")
          : row.label.replace(/近(\d+)交易日/, "$1日");
        return `<span class="sub-pane-header-reading" style="color:${row.color}" data-sub-header-reading="${row.key}" title="${escapeHTML(row.label + " " + value + missing)}"><span>${escapeHTML(label)}</span><b>${escapeHTML(value)}</b></span>`;
      }).join("");
      header.dataset.readingIndex = bar?.i ?? "";
      header.querySelector(".sub-pane-header-title").title = bar ? bar.date + " " + bar.time : "无可见K线";
    }
    function hasSubSeriesLegend(sub) {
      return !["cci", "atr", "mfi", "cmf", "bodyChange"].includes(sub.id);
    }
    function subHistogramKey(sub) {
      return sub.id === "changeAmplitude" ? "change" : sub.id === "macd" ? "macdColumn" : sub.id;
    }
    function subLegendSeries(sub) {
      const columns = [sub.dailyHistogram, ...sub.histograms].filter(Boolean);
      if (["volume", "amount"].includes(sub.id)) columns.unshift({ key: sub.id,
        label: sub.id === "volume" ? "成交量" : "成交额", color: "var(--text)" });
      if (sub.histogram) columns.unshift({ key: subHistogramKey(sub),
        label: sub.id === "changeAmplitude" ? "涨跌幅" : "MACD柱", color: "var(--text)" });
      return [...columns, ...sub.lines];
    }
    function isolatedSubSeries(number) {
      const state = subSeriesIsolation.get(number);
      return state?.touch || state?.hover || state?.focus || null;
    }
    function syncSubSeriesContexts() {
      chartSettings.subPanes.forEach((pane, index) => {
        const kind = pane.subIndicator, group = indicatorParameters.groupFor(kind), priceKind = kind === "listMacd" ? "macd" : kind;
        const context = JSON.stringify([pane.visible, kind,
          group ? indicatorParameters.resolveParameters(pane, period)[group] : null,
          Object.keys(indicatorParameters.priceRoles[priceKind] || {}).map(role => indicatorParameters.resolvePriceSource(chartSettings, priceKind, role)),
          kind === "changeAmplitude" ? [indicators.changeAmplitudePeriod(pane, period), pane.changeAmplitudeFilter, pane.changeAmplitudeCompare] : null,
          isListBreadthPane(kind) ? [kind === "industryPriceChange" ? [groupsVersion, groupsState] : listBreadthScopeRevision,
            kind === "listThreshold" ? pane.listThresholdStats : isPriceStatsPane(kind) ? pane.listPriceStats : null,
            pane.listBaselineDate] : null,
          kind.startsWith("industry") ? industryForStock(stock.key)?.id : null]);
        if (subSeriesContexts.get(index + 1) !== context) subSeriesIsolation.delete(index + 1);
        subSeriesContexts.set(index + 1, context);
      });
    }
    function updateSubSeriesLegend(header, number, sub) {
      let group = header.querySelector(".sub-series-legend");
      if (!group) {
        group = document.createElement("div");
        group.setAttribute("role", "group"); header.append(group);
      }
      // Keep the existing range-return hooks for consumers of that chart.
      group.className = "sub-series-legend" + (sub.id === "rangeReturn" ? " range-return-legend" : "");
      group.setAttribute("aria-label", sub.name + "图例：悬停、聚焦或触屏点按单显，Esc恢复全部");
      const series = subLegendSeries(sub);
      const signature = JSON.stringify([sub.id, sub.unit, series.map(({ key, label, color }) => [key, label, color])]);
      // Cursor readings change often; retain the hovered/focused buttons across redraws.
      if (group.dataset.series !== signature) {
        group.replaceChildren(...series.map(row => {
          const button = document.createElement("button"); button.type = "button";
          button.className = "sub-series-legend-item" + (sub.id === "rangeReturn" ? " range-return-legend-item" : "");
          button.dataset.subLegendSeries = row.key;
          if (sub.id === "rangeReturn") button.dataset.rangeReturnSeries = row.key;
          button.dataset.seriesKind = sub.lines.includes(row) ? "line" : "column";
          button.style.color = row.color; button.textContent = row.label;
          button.title = row.label + (sub.unit ? " / " + sub.unit : "") + "；悬停、聚焦或触屏点按仅显示；移开、失焦、点按图例外或按Esc恢复全部";
          return button;
        }));
        group.dataset.series = signature;
      }
      const isolated = isolatedSubSeries(number);
      for (const button of group.children) button.setAttribute("aria-pressed", String(button.dataset.subLegendSeries === isolated));
    }
    function changeSubSeriesIsolation(event, source, entering) {
      if (event.pointerType === "touch") return;
      const button = event.target.closest("[data-sub-legend-series]");
      if (!button || button.contains(event.relatedTarget) || app.getAttribute("aria-busy") === "true") return;
      const number = Number(button.closest("[data-sub-pane]").dataset.subPane);
      const before = isolatedSubSeries(number), state = subSeriesIsolation.get(number) || {};
      state[source] = entering ? button.dataset.subLegendSeries : null;
      if (entering) state.touch = null;
      if (state.hover || state.focus || state.touch) subSeriesIsolation.set(number, state); else subSeriesIsolation.delete(number);
      if (before !== isolatedSubSeries(number)) scheduleRender();
    }
    subPaneHeaders.addEventListener("pointerover", event => changeSubSeriesIsolation(event, "hover", true));
    subPaneHeaders.addEventListener("pointerout", event => changeSubSeriesIsolation(event, "hover", false));
    subPaneHeaders.addEventListener("focusin", event => changeSubSeriesIsolation(event, "focus", true));
    subPaneHeaders.addEventListener("focusout", event => changeSubSeriesIsolation(event, "focus", false));
    function onLegendPointerDown(event) {
      const button = event.target.closest("[data-sub-legend-series]");
      if (button && subPaneHeaders.contains(button)) {
        if (event.pointerType !== "touch" || app.getAttribute("aria-busy") === "true") return;
        // Prevent synthetic mouse focus from persisting after a tap outside the legend.
        event.preventDefault();
        const number = Number(button.closest("[data-sub-pane]").dataset.subPane);
        subSeriesIsolation.set(number, { touch: button.dataset.subLegendSeries }); scheduleRender();
      } else if (!event.target.closest(".sub-series-legend")) {
        let changed = false;
        for (const [number, state] of subSeriesIsolation) if (state.touch) { subSeriesIsolation.delete(number); changed = true; }
        if (changed) scheduleRender();
      }
    }
    document.addEventListener("pointerdown", onLegendPointerDown, true);
    subPaneHeaders.addEventListener("keydown", event => {
      if (event.target.closest("[data-sub-legend-series]") && !event.altKey
          && ["Enter", " ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "[", "]"].includes(event.key)) event.stopPropagation();
    });
    function resetSubSeriesIsolation() {
      if (!subSeriesIsolation.size) return false;
      subSeriesIsolation.clear(); scheduleRender(); return true;
    }
    card.addEventListener("keydown", event => {
      if (event.key === "Escape" && resetSubSeriesIsolation()) {
        event.preventDefault(); event.stopPropagation();
      }
    });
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
      if (kind === "bodyChange") return (value > 0 ? "+" : "") + value.toFixed(2) + "%";
      if (unit === "股") return (value < 0 ? "−" : "") + fmtVol(Math.abs(value)) + "股";
      if (unit === "元" && kind === "amount") return fmtAmount(value) + "元";
      if (unit === "日") return value + "日";
      if (unit === "只") return value.toLocaleString("zh-CN") + "只";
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
    function topThresholdMarkup(sub) {
      const entries = [];
      function add(label, stats, rank = "max", absolute = false) {
        if (!stats) return;
        entries.push(`<span class="sub-top-threshold">${escapeHTML(label)} <b>${rank === "min" ? "≤" : "≥"} ${escapeHTML(formatSubValue(stats.cutoff, "%", true))}</b>`
          + `<small>${absolute ? "绝对值 · " : ""}${stats.displayed}/${stats.total}根</small></span>`);
      }
      if (sub.ranking) {
        const { change, amplitude } = sub.ranking;
        if (change.enabled) {
          if (sub.combinedTop) add(`涨跌幅 Top ${change.percent}%`, sub.combinedTop, change.rank, true);
          else for (const [key, label] of [["up", "上涨"], ["down", "下跌"]]) add(`${label} Top ${change.percent}%`, sub.topSummary?.[key], change.rank, true);
        }
        if (amplitude.enabled) add(`振幅 Top ${amplitude.percent}%`, sub.amplitudeTopSummary?.combined, amplitude.rank);
      } else {
        const series = sub.id === "rangeReturn" ? [sub.dailyHistogram, ...sub.histograms].filter(Boolean) : [sub];
        for (const item of series) {
          const top = item.topSummary;
          if (!top) continue;
          for (const [key, label] of [["up", "上涨"], ["down", "下跌"]]) if (top.mode === "both" || top.mode === key) {
            add(`${sub.id === "rangeReturn" ? item.label + " · " : ""}${label} Top ${top.percent}%`, top[key], top.rank, true);
          }
        }
      }
      return entries.length ? `<div class="sub-top-thresholds" data-sub-top-thresholds aria-label="Top实际阈值"><span class="section-note">实际阈值</span>${entries.join("")}<small class="sub-top-hint">点选保留的 Top 信号，查看次日及后3、5、10、20日区间涨跌幅。</small></div>` : "";
    }
    function signalReadings(bar, sub) {
      const signal = sub.signalAnnotations?.[bar.i];
      return signal ? [{ key: "priorFiveReturn", label: "前5日累计涨跌幅", value: signal.priorFiveReturn, unit: "%",
        color: signal.priorFiveReturn > 0 ? "var(--up)" : signal.priorFiveReturn < 0 ? "var(--down)" : "var(--muted)",
        missing: signal.priorFiveReason ? "（" + signal.priorFiveReason + "）" : "" },
      { key: "previousSignalGap", label: "距上次信号", value: signal.gapDays, unit: "日", color: "var(--accent)",
        missing: signal.gapReason ? "（" + signal.gapReason + "）" : "" },
      ...[1, 3, 5, 10, 20].map(days => {
        const item = signal.forwardReturns?.[days], value = item?.returnPct;
        const reason = item?.reason || "缺少后续区间涨跌幅的日线辅助数据";
        return { key: "forwardReturn" + days, label: days === 1 ? "次日涨跌幅" : `后${days}日区间涨跌幅`, value, unit: "%",
          color: value > 0 ? "var(--up)" : value < 0 ? "var(--down)" : "var(--muted)",
          title: `${bar.date}收盘 → ${item?.targetDate || "尚无完整终点"} · ${Number.isFinite(value) ? "同复权收盘价计算" : reason}`,
          missing: Number.isFinite(value) ? "" : /未到期|尚未收盘/.test(reason) ? "（未到期）" : "（缺失）" };
      })] : [];
    }
    function subReadings(bar, sub) {
      if (sub.id === "bodyChange") {
        const first = bars[bar.i - sub.lookback + 1], value = sub.histogram[bar.i];
        const reference = sub.comparisonChangePct[bar.i], comparison = indicators.compareBodyChange(value, reference);
        const baseline = period === "day" ? "昨收" : ["week", "month", "cycle"].includes(period) ? "上一周期收盘" : "同日前一根收盘／每日首时段昨收";
        const reason = !first ? `历史不足${sub.lookback}${indicators.periodUnit(period)}` : `区间首根${baseline}、末根真实收盘或必要因子缺失／无效`;
        const start = first ? first.cycle?.labelStart || first.cycle?.start || stock.periodStarts[first.date] || first.date + " " + first.time : "历史不足";
        return [{ key: "bodyChange", label: `实体涨幅 · N=${sub.lookback} · ${start} — ${bar.date} ${bar.time}`,
          value, unit: "%", color: value > 0 ? "var(--up)" : value < 0 ? "var(--down)" : "var(--muted)",
          missing: Number.isFinite(value) ? "" : `（历史不足${sub.lookback}${indicators.periodUnit(period)}、开收盘价或必要因子缺失）` },
        { key: "comparisonChange", label: `参考涨跌幅 · N=${sub.lookback} · 首根${baseline}`, value: reference, unit: "%",
          color: "var(--muted)", missing: `（${Number.isFinite(reference) ? "" : reason + "；"}${indicators.bodyChangeComparison.labels[comparison]}）` }];
      }
      if (sub.id === "listThreshold") {
        const point = sub.listPoints?.[bar.i];
        if (!point) return [{ key: "listMissing", label: sub.listMessage || "该时点无有效列表样本", value: null }];
        return point.windows.flatMap((stats, i) => ["greater", "less"].map(key => ({ key: key + i,
          label: `${stats.days === null ? "固定基准" : "近" + stats.days + "交易日"} ${listThresholdLabel(sub.listThresholdStats, key)} · 命中 ${stats.counts[key]}只 · 有效 ${stats.eligible} / ${stats.total}只 · 缺失 ${stats.missing}只`,
          value: stats.rates[key], unit: "%", unsigned: true, color: key === "greater" ? "#ff4d5e" : "#23dc87" })));
      }
      if (isPriceStatsPane(sub.id)) {
        const point = sub.listPoints?.[bar.i];
        if (!point) return [{ key: "listMissing", label: sub.listMessage || "该时点无有效列表样本", value: null }];
        return point.windows.flatMap((stats, i) => {
          const prefix = stats.days === null ? "固定基准" : "近" + stats.days + "交易日";
          return (isChangeStatsPane(sub.id) ? ["up", "down"] : ["amplitude"]).map(key => ({ key: key + i,
            label: `${prefix} ${key === "up" ? "上涨" : key === "down" ? "下跌" : "振幅达标"} · ${stats.counts[key]} / ${stats.eligible}只`,
            value: stats.rates[key], unit: "%", unsigned: true,
            color: listWindowColors[i] }));
        });
      }
      if (["listBaseline", "listMacd"].includes(sub.id)) {
        const point = sub.listPoints?.[bar.i];
        if (!point) return [{ key: "listMissing", label: sub.listMessage || "该时点无有效列表样本", value: null }];
        const labels = sub.id === "listBaseline" ? { up: "高于基准", down: "低于基准", neutral: "等于基准" } : { up: "MACD多头", down: "MACD空头", neutral: "MACD中性" };
        return Object.entries(labels).map(([key, label]) => ({ key, label: label + " · " + percent(point.rates[key]),
          value: point.counts[key], unit: "只", color: key === "up" ? "#ff4d5e" : key === "down" ? "#23dc87" : "#ffd000" }));
      }
      if (isIndustryThresholdPane(sub.id)) {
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
          missing: !Number.isFinite(value) ? `（历史不足${sub.lookback}${indicators.periodUnit(period)}、前收或行情缺失）` : !Number.isFinite(drawn) ? "（已过滤）" : "" };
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
        const header = subPaneHeaders.querySelector(`[data-sub-pane="${number}"]`);
        if (header) updateSubPaneHeaderReadings(header, sub, bar);
        if (sub.id === "bodyChange" && number === chartSettings.activeSubPane) {
          chartSettingsRoot.querySelector("[data-body-change-range]").textContent = bar ? subReadings(bar, sub)
            .map(reading => reading.label + " " + formatSubValue(reading.value, reading.unit, reading.unsigned, sub.id) + (reading.missing || "")).join("；") : "当前无可见K线";
        }
        let subLegend = subLegends.querySelector(`[data-sub-pane="${number}"]`);
        if (!subLegend) {
          subLegend = subLegendTemplate.cloneNode(true); subLegend.dataset.subPane = number;
          const title = document.createElement("button"); title.type = "button"; title.className = "text-button sub-legend-title";
          subLegend.querySelector(".sub-legend-title").replaceWith(title); subLegends.append(subLegend);
        }
        subLegend.querySelector(".sub-legend-title").textContent = "副图 " + number + " · " + sub.name + (sub.warnings?.length ? " · " + sub.warnings.join("；") : "") + (sub.unit ? " / " + sub.unit : "") + (number === chartSettings.activeSubPane ? " · 正在编辑副图 " + number : "");
        subLegend.querySelector(".sub-legend-date").textContent = bar ? bar.date + " " + bar.time : "无可见K线";
        const statistics = subLegend.querySelector(".sub-legend-statistics-body");
        statistics.replaceChildren();
        subLegend.querySelector(".sub-legend-values").innerHTML = (bar ? subReadings(bar, sub) : []).map(reading =>
          `<span style="color:${reading.color}" data-sub-reading="${reading.key}"${reading.title ? ` title="${escapeHTML(reading.title)}"` : ""}>${escapeHTML(reading.label)} <b>${escapeHTML(formatSubValue(reading.value, reading.unit, reading.unsigned, sub.id) + (reading.missing || ""))}</b></span>`).join("")
          + topThresholdMarkup(sub)
          + (sub.signalAnnotations?.[bar?.i] ? '<span class="sub-forward-method">后续涨跌幅以信号当日收盘为基准，按共同交易日计算；仅用于历史复盘，未到期及缺失不补值。悬停查看终点与缺失原因。</span>' : "")
          + (sub.id === "rangeReturn" ? '<span class="indicator-tip">同柱叠加 · 涨空心 / 跌实心</span>' : "")
          + (sub.id === "bodyChange" ? `<span class="indicator-tip" data-body-comparison-rule>${escapeHTML(indicators.bodyChangeComparison.rule)}</span>` : "")
          + (isIndustryThresholdPane(sub.id) ? `<span class="indicator-tip">${escapeHTML(sub.industryMessage)} · 累计阈值 0 / 3 / 5 / 7 / 10%，高阈值覆盖低阈值</span>`
            : sub.id === "industryPriceChange" ? `<span class="indicator-tip">${escapeHTML(sub.industryScopeLabel)} · 同窗口涨跌同色，上涨向上、下跌向下</span>` : "");
        if (sub.windowSummary) {
          const summary = sub.windowSummary;
          const counts = [["up", "上涨"], ["down", "下跌"], ["flat", "平盘"]].map(([key, label]) =>
            coloredSubSummary(`${label} ${summary[key].count} 根（${percent(summary[key].rate)}）`, Number.isFinite(summary[key].rate) ? key : "flat"));
          statistics.insertAdjacentHTML("beforeend",
            `<span class="indicator-tip change-amplitude-summary" data-sub-window-summary>窗口涨跌统计：${counts.join(" · ")}`
              + escapeHTML(` · 有效 ${summary.count} / ${summary.total} 根 · 缺失 ${summary.missing} 根 · 原始值，含平盘占比`)
              + directionSubStatistics(summary) + "</span>");
        }
        if (sub.ranking) {
          const parts = ["change", "amplitude"].map(key => {
            const rank = sub.ranking[key];
            return `${key === "change" ? "涨跌幅" : "振幅"}Top：${rank.enabled ? (rank.rank === "min" ? "绝对值最小" : "绝对值最大") + " " + rank.percent + "%" + (key === "change" ? rank.group === "combined" ? " · 合并（含零值）" : " · 涨跌分别排名" : "") : "关闭"}`;
          });
          statistics.insertAdjacentHTML("beforeend", `<span class="indicator-tip" data-sub-independent-ranking>${escapeHTML(parts.join("；") + " · 先按原始样本排名，再与数值条件取交集；并列全部保留。")}</span>`);
        }
        if (sub.topSummary && !sub.ranking) {
          const top = sub.topSummary;
          const count = top.up.displayed + top.down.displayed;
          const counts = [["up", "上涨"], ["down", "下跌"]].map(([key, label]) =>
            coloredSubSummary(`${label} ${top[key].displayed} 根（${percent(count ? top[key].displayed / count * 100 : null)}）`, count ? key : "flat"));
          const summaries = ["up", "down"].filter(direction => top.mode === "both" || top.mode === direction).map(direction => {
            const group = top[direction], label = direction === "up" ? "上涨" : "下跌";
            const cutoff = group.cutoff === null ? "—" : formatSubValue(direction === "up" ? group.cutoff : -group.cutoff, "%");
            return coloredSubSummary(`${label}Top ${top.percent}%：显示 ${group.displayed} / ${group.total} 根 · 边界 ${cutoff}`, group.cutoff === null ? "flat" : direction);
          });
          statistics.insertAdjacentHTML("beforeend",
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
          statistics.insertAdjacentHTML("beforeend",
            `<span class="indicator-tip change-amplitude-summary range-return-top-group" data-range-return-top-series="${escapeHTML(series.key)}">`
            + `<span style="color:${series.color}">${escapeHTML(series.label)}</span> · <span data-sub-top-summary>${summaries.join("；")} · 并列全部保留</span>`
            + `<span class="change-amplitude-summary" data-sub-top-statistics title="占比以本组通过Top过滤的实际涨跌柱为分母，边界并列全部计入，不计平盘和缺失值。">${escapeHTML(`Top ${top.percent}% 涨跌统计：`) + counts.join(" · ") + escapeHTML(` · 合计 ${count} 根`) + directionSubStatistics(series.topStatistics)}</span>`
            + (count ? "" : '<span class="change-amplitude-summary" data-sub-top-empty>当前窗口本组无符合Top筛选的涨跌柱。</span>') + "</span>");
        }
        subLegend.querySelector(".sub-legend-statistics").hidden = !statistics.childElementCount;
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
          + subReadings(bar, sub).map(reading => `<div class="tooltip-sub-reading" style="color:${reading.color || "var(--muted)"}"${reading.title ? ` title="${escapeHTML(reading.title)}"` : ""}><span>${escapeHTML(reading.label)}</span> <b>${escapeHTML(formatSubValue(reading.value, reading.unit, reading.unsigned, sub.id) + (reading.missing || ""))}</b></div>`).join("")
          + topThresholdMarkup(sub)
          + (sub.id === "bodyChange" ? `<p class="section-note" data-body-comparison-rule>${escapeHTML(indicators.bodyChangeComparison.rule)}</p>` : "")
          + (pane.subDisplay.states && sub.states[bar.i].labels.length ? `<p class="tooltip-sub-states">${escapeHTML(sub.states[bar.i].labels.join(" · "))}</p>` : "") : '<p class="section-note">无可见K线</p>');
        const persistent = group.querySelector("[data-sub-persistent]");
        if (group.summarySub === sub && !sub.id.startsWith("industry") && !sub.id.startsWith("list")) continue;
        group.summarySub = sub;
        if (sub.id === "changeAmplitude") {
          const summary = sub.overallStatistics;
          const history = sub.historyRange;
          const top = sub.topSummary;
          const directions = { up: "上涨", down: "下跌", both: "涨跌双向" };
          persistent.innerHTML = `<p class="section-note">历史 ${escapeHTML(history.start || "—")} — ${escapeHTML(history.end || "—")} · 已显示时段 · 有效 ${summary.count}根 · 缺失 ${summary.missing}根 · 原始值，含平盘</p>`
            + summaryInformation(summary, "整体")
            + (sub.ranking ? `<p class="section-note">窗口 ${windowDates[0]} — ${windowDates.at(-1)} · ${["change", "amplitude"].map(key => {
              const rank = sub.ranking[key], op = { gt: ">", ge: "≥", lt: "<", le: "≤" }[pane.changeAmplitudeCompare[key]];
              return `${key === "change" ? "涨跌幅" : "振幅"}：绝对值 ${op} ${pane.changeAmplitudeFilter[key]}%；Top ${rank.enabled ? (rank.rank === "min" ? "最小" : "最大") + rank.percent + "%" + (key === "change" ? rank.group === "combined" ? "（合并含零）" : "（涨跌分别）" : "") : "关闭"}`;
            }).map(escapeHTML).join("；")}</p>` + (sub.topStatistics ? summaryInformation(sub.topStatistics, "涨跌幅筛选") : "") : top ? `<p class="section-note">窗口 ${windowDates[0]} — ${windowDates.at(-1)} · ${directions[top.mode]} · Top ${top.percent}% · 绝对涨跌幅 ${{ gt: ">", ge: "≥", lt: "<", le: "≤" }[pane.changeAmplitudeCompare.change]} ${pane.changeAmplitudeFilter.change}%</p>`
              + ["up", "down"].filter(direction => top.mode === "both" || top.mode === direction).map(direction => `<p class="section-note">${directions[direction]}排名样本 ${top[direction].total} · 保留 ${top[direction].displayed} · 截止幅度 ${formatSubValue(top[direction].cutoff === null ? null : (direction === "up" ? 1 : -1) * top[direction].cutoff, "%")}</p>`).join("")
              + summaryInformation(sub.topStatistics, "Top") : '<p class="section-note" data-top-disabled>Top 未开启</p>');
        } else if (isListBreadthPane(sub.id)) {
          const point = bar && sub.listPoints?.[bar.i];
          persistent.innerHTML = `<p class="section-note">${sub.id === "industryPriceChange" ? escapeHTML(sub.industryScopeLabel) : `当前列表：${escapeHTML(listBreadthScope.label)} · ${listBreadthScope.codes.length}只 · 包含所有分页`}</p>`
            + `<p class="section-note">${escapeHTML(sub.listMessage)}</p>`
            + (point?.windows ? point.windows.map(stats => sub.id === "listThreshold"
              ? `<p class="section-note">${stats.days === null ? "固定基准" : "近" + stats.days + "交易日"} · 基准 ${escapeHTML(stats.baselineDate || "历史不足")} · ${escapeHTML(listThresholdLabel(sub.listThresholdStats, "greater"))} 命中 ${stats.counts.greater}只 · ${escapeHTML(listThresholdLabel(sub.listThresholdStats, "less"))} 命中 ${stats.counts.less}只 · 有效 ${stats.eligible} / ${stats.total}只 · 缺失 ${stats.missing}只 · ${sub.listThresholdStats.metric === "change" ? "平盘" : "零振幅"} ${stats.flat}只 · 两条件独立，分母包含所有有效股票</p>`
              : `<p class="section-note">${stats.days === null ? "固定基准" : "近" + stats.days + "交易日"} · 基准 ${escapeHTML(stats.baselineDate || "历史不足")} · 达标 ${stats.matched}只 · 有效 ${stats.eligible} / ${stats.total}只 · 未达标 ${stats.below}只 · 缺失 ${stats.missing}只 · ${isChangeStatsPane(sub.id) ? "平盘" : "零振幅"} ${stats.flat}只 · 分母包含未达标股票</p>`).join("")
              : point ? `<p class="section-note">有效 ${point.eligible} / ${point.total}只 · 缺失 ${point.missing}只 · 占比分母含相等／中性股票</p>` : "")
            + (sub.listIssues?.length ? `<p class="section-note">${escapeHTML([...new Set(sub.listIssues.map(row => row.reason))].slice(0, 4).join("；"))}</p>` : "");
        } else if (isIndustryThresholdPane(sub.id)) {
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
    function updatePriceLevels(bar = null) {
      if (!priceLevelGroup || !closeGeometry) return;
      priceLevelGroup.replaceChildren();
      const settings = chartSettings.priceLevels, g = closeGeometry, at = bar || g.last;
      priceLevelInformation.hidden = activeView !== "chart" || !settings.enabled;
      if (priceLevelInformation.hidden) return;
      const result = priceLevelCalculator(at?.i ?? -1, settings), rows = [];
      const readings = Object.entries(indicators.priceLevelTypes).map(([key, type]) => {
        const value = result.values[key], y = Number.isFinite(value) ? g.py(value) : NaN;
        const outside = Number.isFinite(value) && (!Number.isFinite(y) || y < g.top || y > g.bottom);
        const reason = result.reason || result.levelReasons[key] || (value === null ? indicators.priceLevelMissingReason(key, settings) : "");
        if (settings.visible[key] && Number.isFinite(value) && !outside) {
          const same = rows.find(row => row.value === value);
          if (same) same.types.push({ key, ...type });
          else rows.push({ value, y, types: [{ key, ...type }] });
        }
        const note = [reason, outside ? "超出可见价格范围" : "", settings.visible[key] ? "" : "已隐藏"].filter(Boolean).join("；");
        return `<div data-price-level-reading="${key}" data-price-level-status="${reason ? "unavailable" : outside ? "offscreen" : "available"}" style="color:${type.color}"><span>${type.label}</span><b>${value === null ? "—" : value.toFixed(2)}</b>${note ? `<small>${escapeHTML(note)}</small>` : ""}</div>`;
      });
      priceLevelInformation.innerHTML = `<h4>价位线 · ${bar ? "光标" : "窗口末根"}</h4><p class="section-note" data-price-level-as-of>${at ? at.date + " " + at.time : "无可见K线"} · ${indicators.priceLevelSummary(settings)}</p>`
        + readings.join("");
      priceLevelInformation.dataset.priceLevelIndex = at?.i ?? "";
      priceLevelInformation.dataset.priceLevelMethod = settings.method;
      rows.sort((a, b) => a.y - b.y);
      rows.forEach((row, i) => { row.labelY = Math.max(g.top + 13, row.y - 5, i ? rows[i - 1].labelY + 15 : -Infinity); });
      for (let i = rows.length - 1; i >= 0; i--) rows[i].labelY = Math.min(rows[i].labelY, i === rows.length - 1 ? g.bottom - 4 : rows[i + 1].labelY - 15);
      const make = (tag, attrs, text, parent = priceLevelGroup) => {
        const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
        for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
        if (text !== undefined) node.textContent = text;
        parent.append(node); return node;
      };
      for (const row of rows) {
        const kinds = row.types.map(type => type.key).join(" ");
        make("line", { x1: g.left, x2: g.right, y1: row.y, y2: row.y, stroke: row.types[0].color, "stroke-width": 1,
          "stroke-dasharray": "8,4", "data-price-level-line": kinds, "data-price-level-price": row.value });
        const label = make("text", { x: g.left + 6, y: row.labelY, "font-size": 11,
          stroke: "var(--panel)", "stroke-width": 3, "paint-order": "stroke", "data-price-level-label": kinds });
        row.types.forEach((type, i) => make("tspan", { fill: type.color }, (i ? "／" : "") + type.label, label));
        make("tspan", { fill: row.types[0].color }, " " + row.value.toFixed(2), label);
      }
    }
    function updateCloseLines(bar = null) {
      if (!closeGroup || !closeGeometry) return;
      closeGroup.replaceChildren();
      const g = closeGeometry, last = g.last;
      const rows = [];
      if (chartSettings.cursorCloseLine !== false && Number.isFinite(bar?.c)) rows.push({ kind: "cursor", value: bar.c, label: "光标", color: "#ffd000" });
      if (chartSettings.windowCloseLine !== false && Number.isFinite(last?.c)) {
        if (rows.length && Math.abs(rows[0].value - last.c) <= 1e-10 * Math.max(1, last.c)) { rows[0].kind = "merged"; rows[0].label = "光标／末根"; }
        else rows.push({ kind: "window", value: last.c, label: "末根", color: "#6da9ff" });
      }
      for (const row of rows) {
        const y = g.py(row.value);
        if (!Number.isFinite(y) || y < g.top || y > g.bottom) continue;
        const make = (tag, attributes, value) => {
          const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
          for (const [key, val] of Object.entries(attributes)) node.setAttribute(key, val);
          if (value !== undefined) node.textContent = value;
          closeGroup.appendChild(node);
        };
        make("line", { x1: g.left, x2: g.right, y1: y, y2: y, stroke: row.color, "stroke-width": 1, "stroke-dasharray": "5,4", "data-close-line": row.kind, "data-close-price": row.value });
        make("text", { x: g.right - 4, y: Math.max(g.top + 12, y - 4), "text-anchor": "end", fill: row.color, "font-size": 11,
          stroke: "var(--panel)", "stroke-width": 3, "paint-order": "stroke", "data-close-label": row.kind }, row.label + " " + row.value.toFixed(2));
      }
    }
    for (const [key, label] of [["cursorCloseLine", "光标收盘线"], ["windowCloseLine", "窗口末根收盘线"]]) {
      const button = document.createElement("button"); button.type = "button"; button.className = "btn"; button.dataset.closeToggle = key;
      button.addEventListener("click", () => applyChartSettings({ ...chartSettings, [key]: chartSettings[key] === false }));
      card.querySelector("[data-chart-backgrounds]").insertAdjacentElement("afterend", button);
      button.textContent = label;
    }
    const priceLevelButton = document.createElement("button"); priceLevelButton.type = "button"; priceLevelButton.className = "btn price-level-toggle";
    priceLevelButton.dataset.priceLevelsToggle = "";
    priceLevelButton.addEventListener("click", () => applyChartSettings({ ...chartSettings, priceLevels: { ...chartSettings.priceLevels, enabled: !chartSettings.priceLevels.enabled } }));
    card.querySelector("[data-chart-backgrounds]").insertAdjacentElement("afterend", priceLevelButton);
    function hideChartCursor(clearKeyboard = true) {
      if (clearKeyboard && playbackTimer !== null) stopPlayback();
      tip.style.display = "none";
      informationHint.hidden = false;
      svg.querySelector("[data-trading-connector]")?.setAttribute("display", "none");
      dateCursor?.setAttribute("display", "none");
      updateCloseLines();
      updatePriceLevels();
      if (clearKeyboard) cursorKeyboard = false;
      if (clearKeyboard) cursorTradeIds = [];
      updateMainLegend();
      updateSubLegend();
      syncStatisticsSummary();
      syncCandleMetrics();
      if (clearKeyboard) syncBaselineSpan();
    }
    const slider = card.querySelector(".date-slider");
    const panel = card.querySelector(".slot-panel");
    card.querySelector(".chart-gap-limit").addEventListener("change", event => {
      applyChartSettings({ ...chartSettings, gapLimit: Number(event.target.value) });
    });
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
      return { stockKey: stock.key, stockName: stock.name, period, periodLabel, adjust: adjustment, baselineDate: industryBaselineDate, cycleContext: stock.cycleContext, cycles: stock.cycles, timeline, dates, periodStarts: stock.periodStarts,
        fullTimeline: bars.filter(bar => selected.has(bar.time)).map(bar => bar.date + " " + bar.time),
        calculationTimeline: bars.map(bar => bar.date + " " + bar.time),
        statisticsTimeline: bars.slice(dateBounds.get(range.start).start, dateBounds.get(range.end).end).map(bar => bar.date + " " + bar.time) };
    };
    card.setDateWindow = (start, count) => {
      if (playbackTimer !== null) stopPlayback();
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
    card.locateQuoteDate = date => {
      const index = dates.findIndex(day => day.slice(0, 10) === date);
      if (index < 0) return false;
      card.setDateWindow(Math.max(0, index - windowDays + 1), windowDays);
      const bar = bars.findLast(row => row.date === date && selected.has(row.time));
      if (bar) { cursorBarIndex = bar.i; cursorKeyboard = true; scheduleRender(); }
      return !!bar;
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
      if (event.target.closest("[data-edit-sub-pane], .main-pane-resize, .sub-pane-header")) return;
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
    const mainPaneHandle = plot.querySelector(".main-pane-resize");
    let mainPaneResize = null;
    function mainPaneScale() {
      const viewHeight = Number(svg.getAttribute("viewBox")?.split(" ")[3]);
      const rendered = svg.getBoundingClientRect().height;
      return viewHeight > 0 && rendered > 0 ? rendered / viewHeight : 1;
    }
    function applyMainPaneHeight(next) {
      const height = Math.min(MAX_MAIN_PANE_HEIGHT, Math.max(MIN_MAIN_PANE_HEIGHT, Math.round(next)));
      if (height === mainPaneHeight) return;
      mainPaneHeight = height;
      scheduleRender();
    }
    function resetMainPaneHeight() {
      if (mainPaneHeight == null) return;
      mainPaneHeight = null;
      scheduleRender();
      queuePreferenceSave();
    }
    function onMainPanePointerDown(event) {
      if (event.button !== 0 || event.isPrimary === false) return;
      event.preventDefault();
      event.stopPropagation();
      mainPaneResize = { id: event.pointerId ?? 0, y: event.clientY, height: Number(svg.dataset.priceHeight), scale: mainPaneScale(), moved: false };
      if (Number.isInteger(event.pointerId)) {
        try { mainPaneHandle.setPointerCapture(event.pointerId); } catch { /* Capture is optional when the pointer stays in the page. */ }
      }
      plot.classList.add("resizing-main");
      document.documentElement.classList.add("resizing-main-pane");
    }
    function onMainPanePointerMove(event) {
      if (!mainPaneResize || (event.pointerId ?? 0) !== mainPaneResize.id) return;
      const dy = (event.clientY - mainPaneResize.y) / mainPaneResize.scale;
      if (!mainPaneResize.moved && Math.abs(dy) < 3) return;
      mainPaneResize.moved = true;
      event.preventDefault();
      applyMainPaneHeight(mainPaneResize.height + dy);
    }
    function endMainPaneResize(event) {
      if (!mainPaneResize || (event.pointerId ?? 0) !== mainPaneResize.id) return;
      if (Number.isInteger(event.pointerId) && mainPaneHandle.hasPointerCapture?.(event.pointerId)) {
        try { mainPaneHandle.releasePointerCapture(event.pointerId); } catch { /* Already released. */ }
      }
      const moved = mainPaneResize.moved;
      mainPaneResize = null;
      plot.classList.remove("resizing-main");
      document.documentElement.classList.remove("resizing-main-pane");
      if (moved) queuePreferenceSave();
    }
    mainPaneHandle.addEventListener("pointerdown", onMainPanePointerDown);
    mainPaneHandle.addEventListener("dblclick", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      resetMainPaneHeight();
    });
    mainPaneHandle.addEventListener("keydown", event => {
      if (event.isComposing || event.key === "Process" || event.keyCode === 229) return;
      const key = event.key;
      if ((key === "ArrowUp" || key === "ArrowDown") && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        applyMainPaneHeight(Number(svg.dataset.priceHeight) + (key === "ArrowDown" ? stepSize(event) : -stepSize(event)));
        queuePreferenceSave();
      } else if (key === "Escape" && !event.altKey && !event.ctrlKey && !event.metaKey && mainPaneHeight != null) {
        event.preventDefault();
        event.stopPropagation();
        resetMainPaneHeight();
      } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Backspace"].includes(key)) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    function stepSize(event) { return event.shiftKey ? 80 : 20; }
    window.addEventListener("pointermove", onMainPanePointerMove);
    window.addEventListener("pointerup", endMainPaneResize);
    window.addEventListener("pointercancel", endMainPaneResize);
    let wheelPixels = 0, wheelZoomPixels = 0, lastWheelTime = 0, lastWheelMode = "";
    plot.addEventListener("wheel", event => {
      if (event.target.closest(".sub-pane-header")) return;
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
    card.querySelector(".show-all").setAttribute("aria-keyshortcuts", "Alt+A");
    card.querySelector(".hide-all").setAttribute("aria-keyshortcuts", "Alt+H");
    card.querySelector(".show-all").title = "全部显示时段（Alt+A）";
    card.querySelector(".hide-all").title = "全部隐藏时段（Alt+H）";
    card.querySelector(".slot-filter > summary").setAttribute("aria-keyshortcuts", "Alt+T");
    card.querySelector(".slot-filter > summary").title = "展开并定位时段选择（Alt+T）";
    card.querySelector("[data-chart-parameters]").setAttribute("aria-keyshortcuts", "Alt+I");
    card.querySelector("[data-chart-parameters]").title = "编辑指标或策略参数（Alt+I）";
    function pinCursor(bar, focus = true) {
      if (!bar || !selected.has(bar.time)) return;
      const day = dates.indexOf(barKey(bar));
      cursorKeyboard = true;
      const nextStart = day < windowStart ? day : day >= windowStart + windowDays ? day - windowDays + 1 : windowStart;
      if (nextStart !== windowStart) { cursorBarIndex = bar.i; windowStart = Math.max(0, Math.min(maxStart, nextStart)); render(); }
      else showChartCursor(bar);
      if (focus) {
        plot.focus({ preventScroll: true });
        plot.scrollIntoView({ block: "nearest" });
      }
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
      if (playbackTimer !== null) stopPlayback();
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
        if (resetSubSeriesIsolation()) return true;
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
      if (windowChanged || lastGapLimit !== chartSettings.gapLimit) {
        lastGapLimit = chartSettings.gapLimit;
        recentGaps = (lastGapLimit ? windowGaps.slice(-lastGapLimit) : windowGaps.slice()).reverse()
          .map((gap, index) => ({ ...gap, rank: index + 1, ...gapFillState(gap, bars, windowLast.i) }));
      }
      card.querySelector(".gap-heading").textContent = (lastGapLimit ? "最近" + lastGapLimit + "个" : "全部") + "价格缺口";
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
      if (app.querySelector(".stock-view") === card) { chartMarkers.setDateRange(period === "cycle" ? { ...getDateWindow(), labelStart: startDate.slice(0, 10), start: startDate.slice(0, 10), end: windowDates.at(-1).slice(0, 10) } : getDateWindow()); stockEventMarkers?.contextChanged(); }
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
      renderRhythm(slotStats);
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
      const cursorWasVisible = dateCursor?.getAttribute("display") === "inline";
      syncIndustry();
      syncListBreadth();
      syncSubSeriesContexts();
      const costs = chartCosts.getSnapshot();
      const { subPanes, activeSubPane, subIndicator, subDisplay, bodyChangePeriods, changeAmplitudePeriods, changeAmplitudeFilter, changeAmplitudeTop, rangeReturnTop,
        cursorCloseLine, windowCloseLine, priceLevels, changeAmplitudeCompare, changeAmplitudeRanking, changeAmplitudeHighlight,
        listBaselineDate, listPriceStats, listThresholdStats, candleStyle, showBackgroundBlocks, showGaps, gapLimit, gapColorSpan, markerStyle, markerStyles, events, ...calculationSettings } = chartSettings;
      const backgroundDisplay = showBackgroundBlocks ? "inline" : "none";
      for (const button of card.querySelectorAll("[data-close-toggle]")) button.setAttribute("aria-pressed", String(chartSettings[button.dataset.closeToggle] !== false));
      priceLevelButton.hidden = activeView !== "chart";
      priceLevelButton.setAttribute("aria-pressed", String(priceLevels.enabled));
      priceLevelButton.textContent = "价位线：" + (priceLevels.enabled ? "开" : "关");
      const backgroundButton = card.querySelector("[data-chart-backgrounds]");
      backgroundButton.setAttribute("aria-pressed", String(showBackgroundBlocks));
      backgroundButton.textContent = "背景色块：" + (showBackgroundBlocks ? "开" : "关");
      const gapButton = card.querySelector("[data-chart-gaps]");
      gapButton.setAttribute("aria-pressed", String(showGaps));
      gapButton.textContent = "缺口：" + (showGaps ? "开" : "关");
      card.querySelector(".chart-gap-limit").value = String(gapLimit);
      const mainGroups = new Set(chartSettings.overlays.map(indicatorParameters.groupFor).filter(Boolean));
      calculationSettings.dailyParameters = Object.fromEntries(Object.entries(chartSettings.dailyParameters).filter(([group]) => mainGroups.has(group)));
      calculationSettings.periodOverrides = Object.fromEntries(Object.entries(chartSettings.periodOverrides).map(([frame, groups]) =>
        [frame, Object.fromEntries(Object.entries(groups).filter(([group]) => mainGroups.has(group)))]));
      if (indicators.priceLevelColorModes[chartSettings.colorMode]) calculationSettings.priceLevels = {
        lookback: priceLevels.lookback, confirmation: priceLevels.confirmation, method: priceLevels.method,
        volumeMultiplier: priceLevels.volumeMultiplier, profileBins: priceLevels.profileBins };
      const settingsKey = JSON.stringify(calculationSettings) + ":" + (chartSettings.overlays.includes("chipCost") ? costs.revision : 0);
      if (indicatorKey !== settingsKey) {
        indicatorData = indicators.calculateMain(bars, chartSettings, { times: TIMES, recordBars: stock.dailyBars, chipRows: costs.key === stock.key ? costs.rows : [], period, calendar: stock.calendar, priceLevelCalculator }); indicatorKey = settingsKey;
      }
      displayReferences = indicatorData.references;
      if (chartSettings.colorMode === "gapContext") {
        if (gapColorSource !== recentGaps || lastGapColorSpan !== gapColorSpan) {
          gapColorSource = recentGaps; lastGapColorSpan = gapColorSpan;
          gapColorReferences = indicators.gapContextReferences(bars, recentGaps, { span: gapColorSpan,
            startIndex: windowBars[0].i, endIndex: windowBars.at(-1).i });
        }
        displayReferences = gapColorReferences;
      }
      displaySubs = subPanes.flatMap((pane, index) => {
        if (!pane.visible) return [];
        const group = indicatorParameters.groupFor(pane.subIndicator);
        const lookback = pane.subIndicator === "bodyChange" ? indicators.bodyChangePeriod(pane, period) : indicators.changeAmplitudePeriod(pane, period);
        const key = JSON.stringify([index, pane.subIndicator, period, group ? indicatorParameters.resolveParameters(pane, period)[group] : null, pane.changeAmplitudeFilter, pane.changeAmplitudeCompare, lookback, chartSettings.priceSources]);
        const cacheId = index + ":" + pane.subIndicator, cached = subCache.get(cacheId);
        let sub = cached?.key === key ? cached.sub : null;
        if (!sub) { sub = indicators.calculateSub(bars, pane, { times: TIMES, period, priceSources: chartSettings.priceSources }); subCache.set(cacheId, { key, sub }); }
        if (isIndustryThresholdPane(sub.id)) {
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
        if (isListBreadthPane(sub.id)) {
          const { result, message } = listBreadth.snapshot(index + 1);
          const points = bars.map(bar => result?.points.get(window.KlineIndustryBreadth.pointKey(bar.date, bar.time, period)) || null);
          const labels = sub.id === "listBaseline" ? { up: "高于基准", down: "低于基准", neutral: "等于基准" } : { up: "MACD多头", down: "MACD空头", neutral: "MACD中性" };
          const thresholdStats = sub.id === "listThreshold", priceStats = isPriceStatsPane(sub.id) || thresholdStats;
          const stats = thresholdStats ? pane.listThresholdStats : pane.listPriceStats;
          sub = { ...sub, listPoints: points, listMessage: message, listIssues: result?.coverage?.issues || [],
            ...(sub.id === "industryPriceChange" ? { industryScopeLabel: industryPriceScope().label } : {}),
            ...(priceStats ? { bounds: sub.id === "listAmplitude" ? [0, 100] : [-100, 100], lines: [],
              ...(thresholdStats ? { listThresholdStats: stats } : {}),
              histograms: (stats.comparisonMode === "fixed" ? [null] : stats.windows).flatMap((days, i) =>
                (thresholdStats ? ["greater", "less"] : isChangeStatsPane(sub.id) ? ["up", "down"] : ["amplitude"]).map(key => ({ key: key + i,
                  label: `${days === null ? "固定基准" : "近" + days + "交易日"} ${thresholdStats ? listThresholdLabel(stats, key) : key === "up" ? "上涨" : key === "down" ? "下跌" : "振幅达标"}`,
                  color: thresholdStats ? key === "greater" ? "#ff4d5e" : "#23dc87" : listWindowColors[i], groupIndex: i,
                  groupCount: stats.comparisonMode === "fixed" ? 1 : stats.windows.length,
                  values: points.map(point => Number.isFinite(point?.windows[i]?.rates[key]) ? point.windows[i].rates[key] * (["down", "less"].includes(key) ? -1 : 1) : null) }))) }
              : {
            bounds: [-Math.max(1, listBreadthScope.codes.length), Math.max(1, listBreadthScope.codes.length)],
            histograms: ["up", "down"].map(key => ({ key, label: labels[key], color: key === "up" ? "#ff4d5e" : "#23dc87",
              values: points.map(point => point?.eligible ? point.counts[key] * (key === "down" ? -1 : 1) : null) })),
            lines: [{ key: "neutral", label: labels.neutral, color: "#ffd000", values: points.map(point => point?.eligible ? point.counts.neutral : null) }] }) };
        }
        const visibleIndices = visible.map(bar => bar.i);
        const filtered = sub.id === "changeAmplitude"
          ? indicators.filterChangeAmplitudeTop(sub, pane.changeAmplitudeTop, visibleIndices, pane.changeAmplitudeRanking)
          : sub.id === "rangeReturn" ? indicators.filterRangeReturnTop(sub, pane.rangeReturnTop, visibleIndices) : sub;
        if (sub.id === "changeAmplitude") {
          const timeKey = JSON.stringify([index, period, lookback, [...selected].sort()]);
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
        `<span style="color:${line.color}">${escapeHTML(line.label + (line.warnings?.length ? " · " + line.warnings.join("；") : ""))}${line.key.startsWith("gmmaLong") ? "（虚线）" : ""}${line.key.startsWith("fearGreed") ? ` <b data-main-value="${line.key}">—</b>` : ""}</span>`).join("");
      if (chartSettings.overlays.includes("zigzag")) legend.innerHTML += '<button class="text-button" type="button" data-zigzag-edit title="设置ZigZag转向幅度和价格来源">ZigZag 参数</button><span class="zigzag-cursor-readout" data-zigzag-cursor-return></span>';
      const tradingMainKinds = ["sma", "ema", "wma", "hma", "dema", "tema", "regression", "vwma", "bbi", "boll", "donchian", "highest", "lowest", "chandelier"];
      const tradingLines = tradingResult ? window.KlineTradingEngine.catalog(tradingResult.strategy, period).filter(row => Object.hasOwn(tradingResult.series, row.key) && tradingMainKinds.includes(row.kind)).map((row, i) => ({
        key: row.key, label: "策略 " + row.label, values: tradingResult.series[row.key], color: ["#f5f5f5", "#ffd000", "#da48d6", "#23dc87"][i % 4] })) : [];
      if (tradingResult?.series["supertrend:line"]) for (const [direction, label, color] of [[1, "上", "#f5f5f5"], [-1, "下", "#ffd000"]]) tradingLines.push({
        key: "supertrend:" + direction, label: "策略 Supertrend " + label, color,
        values: tradingResult.series["supertrend:line"].map((value, i) => tradingResult.series["supertrend:direction"]?.[i] === direction ? value : null) });
      if (tradingResult) { legend.hidden = false; legend.innerHTML += tradingLines.map(line => `<span style="color:${line.color}">${escapeHTML(line.label)}</span>`).join("") + `<span class="indicator-tip">${indicators.markerStyleFor(chartSettings, "signal") === "line" ? "虚线" : "空心" + indicators.markerStyleNames[indicators.markerStyleFor(chartSettings, "signal")]} 收盘信号 · B 买入成交 · S 卖出成交 · 点击查看单笔净收益</span>`; }
      const waiting = chartSettings.overlays.filter(kind => kind !== "chipCost" && indicatorData.overlays.some(line => line.key.startsWith(kind) && !line.values.some(Number.isFinite)));
      if (waiting.length) legend.innerHTML += '<span class="indicator-tip">' + waiting.map(key => mainLabels[key]).join(" / ") + '：历史样本不足，等待暖机</span>';
      updateMainLegend();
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
      card.querySelector(".candle-style-legend").textContent = "K线：" + indicators.candleStyleNames[chartSettings.candleStyle] + (chartSettings.colorStyle === "whole" && ["previousClose", "previousLow", "previousHigh", "previousOpen", "todayOpen", "firstHigh", "firstLow"].includes(chartSettings.colorMode) ? " · 整根按" + indicatorParameters.priceSummary(chartSettings, "color") : "");
      card.querySelector(".candle-style-legend").title = indicators.candleStyleDescriptions[chartSettings.candleStyle];
      const openingComparison = ["openVsPreviousOpen", "openVsPreviousClose"].includes(chartSettings.colorMode);
      const openingTrend = chartSettings.colorMode === "openingTrend";
      const stageColor = indicators.stageColorModes[chartSettings.colorMode];
      const aboveMa = chartSettings.colorMode === "aboveMa", regressionColor = chartSettings.colorMode === "regression", gapContext = chartSettings.colorMode === "gapContext";
      const bodyChangeColor = chartSettings.colorMode === "bodyChangeVsChange";
      const volumePatternColor = chartSettings.colorMode === "volumePattern";
      const amplitudeChangeColor = chartSettings.colorMode === "amplitudeVsChange";
      const candlePatternColor = Boolean(indicators.candlePatternModes[chartSettings.colorMode]);
      const extremaColor = indicators.extremaColorModes[chartSettings.colorMode];
      const priceLevelColor = indicators.priceLevelColorModes[chartSettings.colorMode];
      const filteredCandleColor = stageColor || aboveMa || regressionColor || gapContext || extremaColor || priceLevelColor || bodyChangeColor || volumePatternColor || amplitudeChangeColor || candlePatternColor;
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
      for (const dot of [".gap-up-dot", ".gap-down-dot"]) card.querySelector(dot).parentElement.hidden = !showGaps;
      for (const dot of [".up-dot", ".down-dot"]) card.querySelector(dot).parentElement.hidden = openingTrend || gapContext || Boolean(extremaColor) || Boolean(priceLevelColor) || bodyChangeColor || volumePatternColor || amplitudeChangeColor || candlePatternColor;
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
      card.querySelector(".color-depth-dot").parentElement.hidden = openingTrend || gapContext || Boolean(extremaColor) || Boolean(priceLevelColor) || volumePatternColor || amplitudeChangeColor || candlePatternColor;
      let patternLegend = card.querySelector(".volume-pattern-legend");
      let candlePatternLegend = card.querySelector(".candle-pattern-legend");
      if (!candlePatternLegend) {
        candlePatternLegend = document.createElement("span"); candlePatternLegend.className = "candle-pattern-legend";
        card.querySelector(".chart-legend").prepend(candlePatternLegend);
      }
      candlePatternLegend.hidden = !candlePatternColor;
      if (candlePatternColor) {
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        candlePatternLegend.innerHTML = candlePatternChips().map(([color, label]) => `<span><i style="background:${color}"></i>${label}</span>`).join("")
          + '<span class="candle-pattern-rule"></span><span class="candle-pattern-readout" tabindex="0" aria-label="K线形态详情"></span>';
        candlePatternLegend.querySelector(".candle-pattern-rule").textContent = candlePatternRuleLabel();
        candlePatternLegend.querySelector(".candle-pattern-readout").textContent = candlePatternLabel(reference);
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "未命中／范围外／平盘／行情中断（灰）";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      if (!patternLegend) {
        patternLegend = document.createElement("span"); patternLegend.className = "volume-pattern-legend";
        card.querySelector(".chart-legend").prepend(patternLegend);
      }
      patternLegend.hidden = !volumePatternColor;
      if (volumePatternColor) {
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        patternLegend.innerHTML = volumePatternChips().map(([color, label]) => `<span><i style="background:${color}"></i>${label}</span>`).join("")
          + '<span class="volume-pattern-rule"></span><span class="volume-pattern-readout"></span>';
        patternLegend.querySelector(".volume-pattern-rule").textContent = volumePatternRuleLabel();
        patternLegend.querySelector(".volume-pattern-readout").textContent = volumePatternLabel(reference);
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = chartSettings.volumePatternColor.selected.length ? "未命中／历史不足／无效数据（灰色）" : "未选择量价形态，全部灰色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let amplitudeLegend = card.querySelector(".amplitude-change-legend");
      if (!amplitudeLegend) {
        amplitudeLegend = document.createElement("span"); amplitudeLegend.className = "amplitude-change-legend";
        card.querySelector(".chart-legend").prepend(amplitudeLegend);
      }
      amplitudeLegend.hidden = !amplitudeChangeColor;
      if (amplitudeChangeColor) {
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        amplitudeLegend.innerHTML = amplitudeChangeChips().map(([color, label]) => `<span><i style="background:${color}"></i>${label}</span>`).join("")
          + '<span class="amplitude-change-rule"></span><span class="amplitude-change-readout"></span>';
        amplitudeLegend.querySelector(".amplitude-change-rule").textContent = amplitudeChangeRuleLabel();
        amplitudeLegend.querySelector(".amplitude-change-readout").textContent = amplitudeChangeLabel(reference, stock.periodStarts);
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = chartSettings.amplitudeChangeColor.selected.length ? "未命中／未勾选／缺数据（灰色）" : "未勾选低位、高位，全部灰色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      if (openingTrend) {
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = chartSettings.openingTrends.length
          ? "未选中 / 平开／持平 / 缺数据（灰色）" : "未选择开盘走势，全部灰色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel + " / " + colorLabels.todayOpen.replace(/价$/, "");
      }
      let stageLegend = card.querySelector(".stage-color-legend");
      if (!stageLegend) {
        stageLegend = document.createElement("span"); stageLegend.className = "stage-color-legend";
        card.querySelector(".chart-legend").prepend(stageLegend);
      }
      stageLegend.hidden = !stageColor;
      if (stageColor) {
        const range = chartSettings.records.priceRanges[stageColor.type];
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        stageLegend.textContent = stageColor.label + " · 范围" + range.min + "—" + range.max + indicators.recordUnit(period) + " · " + stageComparisonLabel(reference, period);
        card.querySelector(".up-dot").parentElement.hidden = !stageColor.bullish;
        card.querySelector(".down-dot").parentElement.hidden = stageColor.bullish;
        card.querySelector(stageColor.bullish ? ".up-dot" : ".down-dot").parentElement.lastChild.nodeValue = "命中" + (stageColor.bullish ? "阳线（红）" : "阴线（绿）");
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "未命中 / 平盘 / 缺历史或无效数据";
        card.querySelector(".color-depth-dot").parentElement.title = "按本根开收涨跌幅连续加深，20%及以上为最深色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let extremaLegend = card.querySelector(".extrema-color-legend");
      if (!extremaLegend) {
        extremaLegend = document.createElement("span"); extremaLegend.className = "extrema-color-legend";
        card.querySelector(".chart-legend").prepend(extremaLegend);
      }
      extremaLegend.hidden = !extremaColor;
      if (extremaColor) {
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        extremaLegend.textContent = extremaColorLabel(reference, period);
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "未命中 / 历史不足 / 缺数据（灰色）";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let priceLevelLegend = card.querySelector(".price-level-color-legend");
      if (!priceLevelLegend) {
        priceLevelLegend = document.createElement("span"); priceLevelLegend.className = "price-level-color-legend";
        card.querySelector(".chart-legend").prepend(priceLevelLegend);
      }
      priceLevelLegend.hidden = !priceLevelColor;
      if (priceLevelColor) {
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        priceLevelLegend.textContent = priceLevelColorLabel(reference);
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "未命中 / 历史不足 / 缺数据（灰色）";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let maLegend = card.querySelector(".ma-color-legend");
      if (!maLegend) {
        maLegend = document.createElement("span"); maLegend.className = "ma-color-legend";
        card.querySelector(".chart-legend").prepend(maLegend);
      }
      maLegend.hidden = !aboveMa;
      if (aboveMa) {
        const reference = displayReferences[(windowBars.filter(bar => selected.has(bar.time)).at(-1) || windowBars.at(-1)).i];
        maLegend.textContent = maColorLabel(reference);
        card.querySelector(".up-dot").parentElement.lastChild.nodeValue = "均线之上阳线（红）";
        card.querySelector(".down-dot").parentElement.lastChild.nodeValue = "均线之上阴线（绿）";
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "均线之下 / 相等 / 平盘 / 缺数据或历史";
        card.querySelector(".color-depth-dot").parentElement.title = "按本根开收涨跌幅连续加深，20%及以上为最深色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let regressionLegend = card.querySelector(".regression-color-legend");
      if (!regressionLegend) {
        regressionLegend = document.createElement("span"); regressionLegend.className = "regression-color-legend";
        card.querySelector(".chart-legend").prepend(regressionLegend);
      }
      regressionLegend.hidden = !regressionColor;
      if (regressionColor) {
        const reference = displayReferences[(windowBars.findLast(bar => selected.has(bar.time)) || windowBars.at(-1)).i];
        regressionLegend.textContent = regressionColorLabel(reference);
        const slope = chartSettings.colorRegressionBasis === "slope", priceLabel = reference.comparisonLabel;
        card.querySelector(".up-dot").parentElement.lastChild.nodeValue = slope ? "回归线上升（红）" : priceLabel + "高于回归线（红）";
        card.querySelector(".down-dot").parentElement.lastChild.nodeValue = slope ? "回归线下降（绿）" : priceLabel + "低于回归线（绿）";
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "相等／历史不足或数据缺失（灰）";
        card.querySelector(".color-depth-dot").parentElement.title = (slope ? "按回归值相对前根" : "按" + priceLabel + "相对回归线") + "的幅度连续加深，20%及以上为最深色";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let bodyChangeLegend = card.querySelector(".body-change-color-legend");
      if (!bodyChangeLegend) {
        bodyChangeLegend = document.createElement("span"); bodyChangeLegend.className = "body-change-color-legend";
        card.querySelector(".chart-legend").prepend(bodyChangeLegend);
      }
      bodyChangeLegend.hidden = !bodyChangeColor;
      let bodyChangeKey = card.querySelector(".body-change-comparison-legend");
      if (!bodyChangeKey) {
        bodyChangeKey = document.createElement("span"); bodyChangeKey.className = "body-change-comparison-legend";
        bodyChangeKey.innerHTML = Object.entries(BODY_CHANGE_COLOR_LABELS).map(([key, label]) => {
          const palette = BODY_CHANGE_COLORS[key];
          return `<span data-body-change-legend="${key}"><i style="background:linear-gradient(90deg, ${palette[0]}, ${palette.at(-1)})"></i>${label}</span>`;
        }).join("");
        bodyChangeLegend.after(bodyChangeKey);
      }
      bodyChangeKey.hidden = !bodyChangeColor;
      const colorReadout = chartSettingsRoot.querySelector(".color-body-change-readout");
      colorReadout.hidden = !bodyChangeColor;
      if (bodyChangeColor) {
        const reference = displayReferences[(windowBars.findLast(bar => selected.has(bar.time)) || windowBars.at(-1)).i];
        bodyChangeLegend.textContent = colorReadout.textContent = bodyChangeColorLabel(reference, stock.periodStarts);
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "相等／实体平盘／比较值缺失（灰）";
        card.querySelector(".color-depth-dot").parentElement.title = "按实体涨跌幅的绝对值连续加深，20%及以上最深";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      let gapLegend = card.querySelector(".gap-color-legend");
      if (!gapLegend) {
        gapLegend = document.createElement("span"); gapLegend.className = "gap-color-legend";
        gapLegend.innerHTML = [["before", "缺口前（蓝）"], ["up", "向上缺口后（红）"], ["down", "向下缺口后（绿）"]]
          .map(([key, label]) => `<span><i style="background:${indicators.gapContextColors[key]}"></i>${label}</span>`).join("");
        card.querySelector(".chart-legend").prepend(gapLegend);
      }
      gapLegend.hidden = !gapContext;
      gapLegend.title = "前后各" + gapColorSpan + "根当前周期K线，固定颜色；跟随当前缺口列表，含已回补缺口。缺口前仅作历史对照。";
      if (gapContext) {
        card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "缺口范围外（灰色）";
        card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = closeLabel;
      }
      card.querySelector(".chart-help").textContent = "双击放大/还原整个图表 · 主图下沿拖拽调高度 · ←/→游标 · Ctrl/⌘+←/→快移10根（加Shift为50根） · [/]同一时段跨日 · Shift+滚轮横移 · Ctrl+滚轮缩放 · ↑/↓缩放 · PgUp/PgDn切股 · 1–8周期 · Alt+1～9副图显隐 · Esc关闭 · ?帮助";
      let nodeCursor = 0;
      const keep = new Set();
      const compact = activeView === "trading" && !tradingChartExpanded, full = isChartFullscreen();
      const W = Math.max(280, Math.round(plot.getBoundingClientRect().width) || 1200), baseH = full ? Math.max(360, window.innerHeight - 220 - fullscreenToolbar.getBoundingClientRect().height)
        : compact ? window.innerWidth <= 620 ? 420 : 520 : window.innerWidth <= 620 ? activeView === "trading" ? 560 : 460
          : activeView === "trading" ? Math.min(820, Math.max(620, window.innerHeight - 300)) : Math.min(680, Math.max(480, window.innerHeight - 420));
      const PL = 60, PR = 18, PT = 24, PB = 30;
      drawnWidth = W;
      const compactVolH = Math.min(140, Math.max(124, Math.round(baseH * .19)));
      const volH = subPaneExpanded && displaySubs.length ? Math.max(240, compactVolH * 2) : compactVolH;
      const autoPriceH = baseH - PT - PB - 42 - compactVolH;
      const priceH = mainPaneHeight == null ? autoPriceH : Math.min(MAX_MAIN_PANE_HEIGHT, Math.max(MIN_MAIN_PANE_HEIGHT, mainPaneHeight));
      const paneLayout = layoutSubPaneHeaders(W, PL, PR, PT, priceH, volH);
      const H = baseH + priceH - autoPriceH + Math.max(0, displaySubs.length - 1) * (42 + volH) + (displaySubs.length ? volH - compactVolH : 0) + paneLayout.extraHeight;
      const volTop = paneLayout.layouts.get(displaySubs[0]?.number)?.top ?? PT + priceH + 42;
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.style.height = H + "px"; svg.dataset.priceHeight = priceH; svg.dataset.subHeight = volH; svg.dataset.mainPaneHeight = mainPaneHeight == null ? "auto" : String(priceH);
      for (const { header, headerTop } of paneLayout.layouts.values()) if (header) {
        header.style.top = (headerTop * paneLayout.scale + H * (1 - paneLayout.scale) / 2) + "px";
      }
      const mainPaneHandle = card.querySelector(".main-pane-resize");
      const renderedHeight = svg.getBoundingClientRect().height;
      mainPaneHandle.style.top = Math.round((PT + priceH) * (renderedHeight > 0 ? renderedHeight / H : 1)) + "px";
      mainPaneHandle.setAttribute("aria-valuemin", String(MIN_MAIN_PANE_HEIGHT));
      mainPaneHandle.setAttribute("aria-valuemax", String(MAX_MAIN_PANE_HEIGHT));
      mainPaneHandle.setAttribute("aria-valuenow", String(priceH));
      mainPaneHandle.setAttribute("aria-valuetext", (mainPaneHeight == null ? "自动，" : "") + priceH + "像素");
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
      const subExpand = card.querySelector(".sub-pane-expand");
      subExpand.hidden = !displaySubs.length;
      subExpand.setAttribute("aria-expanded", String(subPaneExpanded));
      subExpand.textContent = subPaneExpanded ? "收起副图" : "展开副图";
      card.querySelector(".chart-fullscreen").textContent = full ? "退出全屏" : "全屏";
      const slot = (W - PL - PR) / windowBars.length, bw = Math.max(.3, slot * .62);
      const firstIndex = windowBars[0].i;
      const baselines = new Map(windowDates.map(day => {
        const bar = windowBars[dateBounds.get(day).start - firstIndex];
        return [day, longPeriod ? bar.previousPeriodClose : bar.previousClose];
      }));
      const logarithmic = priceScale === "log", validPrice = value => Number.isFinite(value) && (!logarithmic || value > 0);
      const baselinePrices = [...baselines.values(), ...windowBars.flatMap(bar => {
        const reference = displayReferences[bar.i]; return [reference.value, reference.openingValue];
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
      closeGeometry = { py, left: PL, right: W - PR, top: PT, bottom: PT + priceH, last: windowBars.findLast(bar => selected.has(bar.time)) };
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
      el("text", { x: PL, y: 12, class: "axis-text", "data-price-axis-label": "" }, "价格 / " + priceUnit + (logarithmic ? " · 对数" : ""));
      svg.setAttribute("aria-label", stock.name + periodLabel + "K线" + (logarithmic ? " · 对数价格坐标" : "") + displaySubs.map(row => " · 副图 " + row.number + " " + row.sub.name).join(""));
      const dateStep = Math.max(1, Math.ceil(windowDates.length / Math.max(2, Math.floor((W - PL - PR) / 80))));
      windowDates.forEach((date, di) => {
        const gx = PL + (dateBounds.get(date).start - firstIndex) * slot;
        el("line", { x1: gx, y1: PT, x2: gx, y2: H - PB, class: "grid-line", "stroke-dasharray": "2,5" });
        if (di % dateStep === 0) el("text", { x: gx + 2, y: H - 10, class: "axis-text" }, date.slice(5));
      });
      // Bands use full OHLC data, so toggling candles cannot invent or erase gaps.
      const gapGroup = el("g", { "pointer-events": "none", display: showGaps ? "inline" : "none", "aria-hidden": !showGaps,
        "data-gap-layer": "gaps", "aria-label": "价格缺口色块与编号" }, undefined, "gap:group");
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
      const customGroup = el("g", { "pointer-events": "none", "aria-label": "自定义时间标记" }, undefined, "custom-time:layer");
      const customLabelRows = new Map();
      for (const marker of customTimeMarkers?.getMarkers(stock.key, bars, { period, periodStarts: stock.periodStarts, cycles: stock.cycles, cycleContext: stock.cycleContext }) || []) {
        const bar = bars[marker.index];
        if (!bar || bar.i < firstIndex || bar.i > windowBars.at(-1).i || !selected.has(bar.time)) continue;
        const mx = x(bar.i);
        const line = el("line", { x1: mx, x2: mx, y1: PT, y2: H - PB, stroke: marker.color, "stroke-width": 1.5,
          "stroke-dasharray": "5,3", "data-custom-time-marker-id": marker.id, "data-custom-time-marker-at": marker.at,
          "data-custom-time-marker-index": bar.i, "vector-effect": "non-scaling-stroke" }, undefined, "custom-time:line:" + marker.id, customGroup);
        el("title", {}, marker.title, "custom-time:title:" + marker.id, line);
        const labelRow = customLabelRows.get(bar.i) || 0;
        customLabelRows.set(bar.i, labelRow + 1);
        el("text", { x: mx + (mx > (PL + W - PR) / 2 ? -4 : 4), y: PT + 12 + labelRow * 12,
          "text-anchor": mx > (PL + W - PR) / 2 ? "end" : "start", fill: marker.color, "font-size": 10,
          "data-custom-time-marker-label": marker.id }, (marker.label || marker.at.slice(5)).slice(0, 16), "custom-time:label:" + marker.id, customGroup);
      }
      const referenceRootGroup = el("g", { "aria-label": "代表指数名称与竖线底部标识" }, undefined, "reference:roots");
      const referenceLabels = [];
      const referenceLayers = Object.fromEntries(["index", "industry"].map(sourceType => [sourceType,
        el("g", { "data-reference-marker-layer": sourceType }, undefined, "reference:layer:" + sourceType, referenceGroup)]));
      for (const day of windowDates) {
        const marker = markerForDate(day);
        if (!marker) continue;
        const gx = x(dateBounds.get(day).start);
        for (const layer of referenceMarkerLayers(marker)) {
          const { source, sourceType } = layer;
          const markerStyle = indicators.markerStyleFor(chartSettings, sourceType);
          const shape = indicators.referenceEventShape(markerStyle, { x: gx, y: PT + 7, top: PT, bottom: H - PB, panelBottom: PT + priceH, boardId: source?.boardId, indexName: source?.indexName, labelLeft: PL + 2, labelRight: W - PR - 2, change: source?.change, color: markerSourceColor(source), up: source?.change > 0, sourceType, slotWidth: slot });
          if (!shape) continue;
          const identity = day + ":" + sourceType + ":" + markerStyle;
          const line = el(shape.tag, { ...shape.attrs, "pointer-events": "none", "data-reference-marker-date": day, "data-reference-marker-type": sourceType, "data-event-style": markerStyle }, undefined, "reference:marker:" + identity, referenceLayers[sourceType]);
          el("title", {}, day + " · " + marker.sources.map(markerSourceText).join("；") + " · " + referenceLayerBasis(layer), "reference-marker-title:" + identity, line);
          if (shape.rootMark) el(shape.rootMark.tag, { ...shape.rootMark.attrs, "data-reference-root-date": day }, shape.rootMark.text,
            "reference:root:" + identity, referenceRootGroup);
          if (shape.labelMark) referenceLabels.push({ day, identity, label: shape.labelMark });
        }
      }
      const placedReferenceLabels = indicators.layoutReferenceLabels(referenceLabels.map(entry => entry.label));
      for (let index = 0; index < referenceLabels.length; index++) {
        const { day, identity } = referenceLabels[index], label = placedReferenceLabels[index];
        el(label.tag, { ...label.attrs, "data-reference-label-date": day }, label.text,
          "reference:label:" + identity, referenceRootGroup);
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
        const reference = displayReferences[bar.i];
        return barKey(bar) + ":" + reference.kind + (openingTrend || filteredCandleColor || Object.hasOwn(reference, "comparisonValue") ? ":" + bar.i : "");
      };
      const references = new Map(windowBars.map(bar => [colorPaintKey(bar),
        { day: barKey(bar), ...displayReferences[bar.i] }]));
      for (const [paintKey, reference] of references) {
        const { day, value: baseline, kind } = reference;
        if (filteredCandleColor) { paints.set(paintKey, colorReferenceColor(null, reference)); continue; }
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
        const reference = displayReferences[b.i], baseline = reference.value;
        const cx = x(b.i), y1 = py(Math.max(b.o, b.c)), y2 = py(Math.min(b.o, b.c));
        const paint = paints.get(colorPaintKey(b));
        const hollow = b.o !== b.c && (chartSettings.candleStyle === "hollow" || chartSettings.candleStyle === "upHollow" && b.c > b.o);
        const bodyHeight = Math.max(1, y2 - y1), border = hollow ? Math.min(1, bw * .25, bodyHeight * .25) : 0;
        const highY = py(b.h), lowY = py(b.l), bodyBottom = y1 + bodyHeight;
        // A stable path node keeps cached candles intact when their style changes.
        const wick = hollow ? (highY < y1 ? `M${cx},${highY}L${cx},${y1}` : "")
          + (lowY > bodyBottom ? `M${cx},${bodyBottom}L${cx},${lowY}` : "") : `M${cx},${highY}L${cx},${lowY}`;
        el("path", { d: wick, fill: "none",
          stroke: !filteredCandleColor && !Object.hasOwn(reference, "comparisonValue") && !openingTrend && b.h === b.l && b.h === baseline ? "#91a1b8" : paint,
          "stroke-width": 1, display, "data-candle-wick-index": b.i }, undefined, "wick:" + b.i);
        el("rect", { x: cx - bw / 2 + border / 2, y: y1 + border / 2, width: bw - border, height: bodyHeight - border,
          fill: hollow ? "none" : !Object.hasOwn(reference, "comparisonValue") && !openingTrend && !bodyChangeColor && b.o === b.c && b.c === baseline ? "#91a1b8" : paint,
          stroke: hollow ? paint : "none", "stroke-width": border, display, "data-candle-body-index": b.i,
          "data-color-reference-value": baseline ?? "", "data-color-reference-kind": reference.kind,
          "data-color-comparison-value": reference.comparisonValue ?? "",
          ...(bodyChangeColor ? { "data-color-body-change-n": reference.lookback, "data-color-body-change-value": reference.bodyChangePct ?? "",
            "data-color-change-value": reference.changePct ?? "", "data-color-body-change-difference": reference.difference ?? "",
            "data-color-body-change-comparison": reference.comparison } : {}),
          ...(stageColor ? { "data-stage-length": reference.stageLength ?? "", "data-stage-highlighted": reference.highlighted } : {}),
          ...(candlePatternColor ? { "data-candle-pattern-highlighted": reference.highlighted,
            "data-stage-shock-triggered": reference.triggered ?? "", "data-stage-shock-distance": reference.distance ?? "" } : {}),
          ...(amplitudeChangeColor ? { "data-amplitude-change-n": reference.lookback, "data-amplitude-change-value": reference.changePct ?? "",
            "data-amplitude-change-amplitude": reference.amplitudePct ?? "", "data-amplitude-change-position": reference.position ?? "",
            "data-amplitude-change-zone": reference.positionZone ?? "", "data-amplitude-change-highlighted": reference.highlighted } : {}),
          ...(volumePatternColor ? { "data-volume-pattern-final": reference.finalPattern ?? "", "data-volume-pattern-matches": reference.matches.join(","),
            "data-volume-pattern-position": reference.position ?? "", "data-volume-pattern-ratio": reference.volumeRatio ?? "" } : {}),
          ...(extremaColor ? { "data-extrema-highlighted": reference.highlighted, "data-price-record-length": reference.priceRecord.length ?? "",
            "data-volume-record-length": reference.volumeRecord?.length ?? "" } : {}),
          ...(priceLevelColor ? { "data-price-level-mode": reference.mode, "data-price-level-highlighted": reference.highlighted, "data-price-level-reference-index": reference.referenceIndex,
            "data-price-level-reason": reference.reason ?? "" } : {}),
          ...(aboveMa ? { "data-color-ma-value": reference.maValue ?? "", "data-color-ma-period": reference.maPeriod, "data-color-ma-highlighted": reference.highlighted } : {}),
          ...(regressionColor ? { "data-color-regression-value": reference.regressionValue ?? "", "data-color-regression-period": reference.regressionPeriod,
            "data-color-regression-basis": reference.regressionBasis } : {}),
          ...(gapContext ? { "data-color-gap-index": reference.gap?.i ?? "", "data-color-gap-rank": reference.gap?.rank ?? "",
            "data-color-gap-side": reference.side ?? "", "data-color-gap-distance": reference.distance ?? "" } : {}),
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
      function linePath(values, project, step = false, filterSlots = false, breakBefore = null) {
        let path = "", connected = false, previousY = null;
        for (const bar of windowBars) {
          const value = values[bar.i];
          if (breakBefore?.[bar.i]) connected = false;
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
      for (const line of indicatorData.overlays) el("path", { d: linePath(line.values, py, line.step, false, line.breakBefore), fill: "none", stroke: line.color,
        "stroke-width": line.key.startsWith("gmma") ? 1 : 1.4, "stroke-opacity": line.key.startsWith("gmma") ? .7 : .95,
        "stroke-dasharray": line.dash || "none", "stroke-linecap": line.key.startsWith("fearGreedPercent") ? "round" : "butt",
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
      for (const { number, pane, sub } of displaySubs) {
        const { top: volTop, headerHeight } = paneLayout.layouts.get(number);
        const paneGroup = el("g", { "data-sub-pane": number, "data-sub-top": volTop, "data-sub-header-height": headerHeight }, undefined, "pane:" + number);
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
          const isolated = isolatedSubSeries(number);
          const shows = key => !isolated || isolated === key;
          // Keep the scale from every series; only drawing and occlusion use the isolated set.
          const drawnColumns = isolated ? subColumns.filter(series => series.key === isolated) : subColumns;
          const subLow = sub.bounds?.[0] ?? (sub.id === "obv" && subValues.length ? Math.min(...subValues) : Math.min(0, ...subValues, ...sub.references));
          const subHigh = sub.bounds?.[1] ?? (sub.id === "obv" && subValues.length ? Math.max(...subValues) : Math.max(1e-6, ...subValues, ...sub.references));
          const subPad = sub.bounds ? 0 : (subHigh - subLow) * .08 || Math.max(Math.abs(subHigh) * .01, 1e-6);
          const signalBand = sub.signalAnnotations?.some(Boolean) ? 20 : 0;
          const sy = value => volTop + volH - signalBand - (value - subLow + subPad) / (subHigh - subLow + 2 * subPad) * (volH - signalBand * 2);
          const subFormat = value => sub.unit === "只" ? Math.abs(value).toLocaleString("zh-CN") : sub.unit === "股" || sub.id === "amount" ? (value < 0 ? "−" : "") + fmtVol(Math.abs(value)) : value.toFixed(2);
          const title = subPaneTitle(number, sub);
          if (sub.id === "bodyChange") {
            const backgrounds = el("g", { "pointer-events": "none", "data-body-comparison-layer": "" }, undefined, "body-comparisons");
            paneGroup.insertBefore(backgrounds, paneGroup.firstChild);
            for (const bar of visible) {
              const comparison = indicators.compareBodyChange(sub.histogram[bar.i], sub.comparisonChangePct[bar.i]);
              const fill = indicators.bodyChangeComparison.colors[comparison];
              if (fill) el("rect", { x: PL + (bar.i - firstIndex) * slot, y: volTop, width: slot, height: volH,
                fill, "fill-opacity": indicators.bodyChangeComparison.opacity, "pointer-events": "none",
                "data-body-comparison-index": bar.i, "data-body-comparison": comparison }, undefined, "body-comparison:" + bar.i, backgrounds);
            }
          }
          if (!hasSubSeriesLegend(sub)) el("text", { x: PL, y: volTop - 9, class: "axis-text", "data-sub-indicator": sub.id, "data-edit-sub-pane": number, role: "button", tabindex: 0,
            "aria-label": title + (turnover ? "（阳线空心 · 阴线实心）" : "") }, title);
          if (turnover) el("text", { x: PL - 10, y: volTop + 8, "text-anchor": "end", class: "axis-text" }, fmtVol(volumeMax));
          else {
            for (const value of [subHigh, ["bodyChange", "rangeReturn", "changeAmplitude", "industryChange", "listBaseline", "listMacd", "listChange", "listThreshold", "industryPriceChange"].includes(sub.id) ? 0 : (subHigh + subLow) / 2, subLow]) {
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
          if (sub.id === "changeAmplitude" && pane.changeAmplitudeHighlight !== false) for (const bar of visible) {
            if (indicators.amplitudeAnomaly(sub.rawValues.change[bar.i], sub.rawValues.amplitude[bar.i])) el("rect", {
              x: PL + (bar.i - firstIndex) * slot, y: volTop, width: slot, height: volH, fill: "#b38aff", "fill-opacity": .18,
              "pointer-events": "none", "data-amplitude-anomaly": bar.i, "data-anomaly-pane": number }, undefined, "amplitude-anomaly:" + bar.i);
          }
          if (isListBreadthPane(sub.id)) for (const series of drawnColumns) for (const bar of visible) {
            const value = series.values[bar.i];
            if (!Number.isFinite(value) || !value) continue;
            const grouped = Number.isInteger(series.groupCount), groupWidth = grouped ? Math.min(bw, slot * .85) : bw;
            const columnWidth = groupWidth / (series.groupCount || 1);
            el("rect", { x: x(bar.i) - groupWidth / 2 + (series.groupIndex || 0) * columnWidth, y: Math.min(sy(value), sy(0)), width: columnWidth * (grouped ? .9 : 1),
              height: Math.abs(sy(value) - sy(0)), fill: series.color, "pointer-events": "none",
              "data-sub-histogram-series": series.key, "data-list-breadth-index": bar.i, "data-list-breadth-direction": series.key, ...(grouped ? { "data-list-window-index": series.groupIndex } : {}) }, undefined, "list:" + series.key + ":" + bar.i);
          }
          if (isIndustryThresholdPane(sub.id)) for (const series of drawnColumns) for (const bar of visible) {
            const value = series.values[bar.i];
            if (!Number.isFinite(value) || value === 0) continue;
            const top = Math.min(sy(value), sy(0)), height = Math.abs(sy(value) - sy(0));
            el("rect", { x: x(bar.i) - bw / 2, y: top, width: bw, height, fill: series.color,
              "data-sub-histogram-series": series.key, "data-industry-bar-index": bar.i, "data-industry-direction": series.industryDirection, "data-industry-threshold": series.threshold }, undefined, "industry:" + series.key + ":" + bar.i);
          }
          if (isIndustryThresholdPane(sub.id)) for (const series of drawnColumns) for (const bar of visible) {
            const value = series.values[bar.i];
            if (!Number.isFinite(value) || value === 0) continue;
            const next = drawnColumns.find(row => row.industryDirection === series.industryDirection && row.threshold > series.threshold);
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
            const color = colorReferenceColor(b.c, displayReferences[b.i]);
            const cx = x(b.i), display = selected.has(b.time) ? "inline" : "none";
            const hollowVolume = b.c > b.o;
            const turnoverAmount = turnoverValue(b);
            if (turnover && shows(sub.id) && Number.isFinite(turnoverAmount)) el("rect", { x: cx - bw / 2, y: vy(turnoverAmount), width: bw, height: volTop + volH - vy(turnoverAmount),
              fill: hollowVolume ? "none" : color, stroke: hollowVolume && turnoverAmount > 0 ? color : "none", "stroke-width": 1,
              opacity: .6, display, "data-sub-histogram-series": sub.id, ["data-" + sub.id + "-bar-index"]: b.i, ["data-" + sub.id + "-direction"]: direction(b.c - b.o) }, undefined, sub.id + ":" + b.i);
          }
          if (sub.histogram && shows(subHistogramKey(sub))) for (const bar of windowBars) {
            if (!selected.has(bar.time)) continue;
            const value = sub.histogram[bar.i];
            if (!Number.isFinite(value)) continue;
            if (["bodyChange", "changeAmplitude"].includes(sub.id) && value === 0) {
              el("line", { x1: x(bar.i) - bw / 2, x2: x(bar.i) + bw / 2, y1: sy(0), y2: sy(0),
                stroke: "var(--muted)", "stroke-width": 1, "pointer-events": "none", "data-sub-histogram-index": bar.i,
                "data-sub-change-value": value, "data-sub-histogram-series": subHistogramKey(sub) }, undefined, "sub-change-flat:" + bar.i);
              continue;
            }
            el("rect", { x: x(bar.i) - bw / 2, y: Math.min(sy(value), sy(0)), width: bw, height: Math.max(.5, Math.abs(sy(value) - sy(0))),
              fill: value >= 0 ? "var(--up)" : "var(--down)", "pointer-events": "none", "data-sub-histogram-index": bar.i, "data-sub-histogram-series": subHistogramKey(sub),
              ...(sub.id === "bodyChange" ? { "data-sub-body-change-value": value } : {}),
              ...(sub.id === "changeAmplitude" ? { "data-sub-change-value": value } : {}) }, undefined, "sub-histogram:" + bar.i);
          }
          if (subColumns.length && !sub.id.startsWith("industry") && !sub.id.startsWith("list")) {
            const columnWidth = Math.min(16, slot * .94);
            const zeroY = sy(0);
            const columnBounds = value => value === 0 ? [zeroY - .5, zeroY + .5] : [Math.min(zeroY, sy(value)), Math.max(zeroY, sy(value))];
            // Clip covered portions so hollow short columns reveal the chart background.
            for (let index = drawnColumns.length - 1; index >= 0; index--) {
              const series = drawnColumns[index];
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
                  const coveringValue = drawnColumns[shorter].values[bar.i];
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
          for (const line of sub.lines.filter(line => shows(line.key))) el("path", { d: linePath(line.values, turnover ? vy : sy, false, true), fill: "none", stroke: line.color,
            "stroke-width": 1.3, "pointer-events": "none", "data-sub-series": line.key }, undefined, "sub-line:" + line.key);
          if (sub.id === "changeAmplitude" && shows("amplitude")) for (const bar of windowBars) {
            if (!selected.has(bar.time)) continue;
            const value = sub.lines[0].values[bar.i];
            if (!Number.isFinite(value)) continue;
            el("circle", { cx: x(bar.i), cy: sy(value), r: Math.min(1.8, slot * .25), fill: sub.lines[0].color,
              "pointer-events": "none", "data-sub-amplitude-index": bar.i, "data-sub-amplitude-value": value }, undefined, "sub-amplitude:" + bar.i);
          }
          if (sub.id === "changeAmplitude" && shows("change")) {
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
              for (const [kind, value, y] of [["amplitude", amplitude, top + 12], ["change", change, top + height - 4]].filter(([kind]) => shows(kind))) {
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
              ? sub.topSummary ? " · 当前窗口无符合Top筛选及阈值的数据，可调整条件或清除过滤" : " · 当前窗口数据均未达到阈值，可降低阈值或清除过滤" : ` · 历史不足${sub.lookback}${indicators.periodUnit(period)}、前收或行情缺失，无法计算涨跌幅及振幅`
              : sub.id === "bodyChange" ? ` · 历史不足${sub.lookback}${indicators.periodUnit(period)}、开收盘价或必要因子缺失，无法计算实体涨幅`
              : isListBreadthPane(sub.id) ? " · " + (sub.id === "industryPriceChange" ? sub.industryScopeLabel + " · " : "") + sub.listMessage + (sub.id === "industryPriceChange" ? " · 当前窗口无有效行业样本" : " · 当前窗口无有效列表样本")
              : isIndustryThresholdPane(sub.id) ? " · " + sub.industryMessage + " · 当前窗口无有效行业样本" : sub.id === "amount" ? " · 成交额数据缺失，请刷新行情或补充本地数据" : sub.id === "rangeReturn"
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
      closeGroup = el("g", { "pointer-events": "none", "aria-hidden": "true", "data-close-lines": "" }, undefined, "close:group");
      priceLevelGroup = el("g", { "pointer-events": "none", "aria-hidden": "true", "data-price-levels": "" }, undefined, "price-levels:group");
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
      // Statistics need a click target above candle hit areas, below stock events & trading badges.
      svg.appendChild(statisticsGroup);
      svg.appendChild(stockEventsGroup);
      for (const marker of svg.querySelectorAll(".trading-candle-marker")) svg.appendChild(marker);
      svg.appendChild(recordLabelGroup);
      const comparisonDate = stockComparison?.getBaselineDate?.() || "";
      if (comparisonDate) {
        const match = bar => {
          if (["week", "month", "cycle"].includes(period)) {
            const end = bar.date, start = (period === "cycle" ? bar.cycle?.labelStart : stock.periodStarts?.[end])?.slice(0, 10) || end;
            return start <= comparisonDate && comparisonDate <= end;
          }
          return bar.date === comparisonDate && (period !== "day" || bar.time === "15:00");
        };
        const visibleBars = windowBars.filter(bar => selected.has(bar.time));
        const baselineBar = period === "day" ? visibleBars.find(match) : visibleBars.findLast(match);
        if (baselineBar) {
          const bx = x(baselineBar.i);
          const baselineLine = el("line", { x1: bx, x2: bx, y1: PT, y2: PT + priceH, stroke: "#d7e3f4", "stroke-width": 1.5,
            "vector-effect": "non-scaling-stroke", "pointer-events": "none", "data-comparison-baseline": baselineBar.date + " " + baselineBar.time }, undefined, "comparison-baseline");
          const baselineLabel = el("text", { x: Math.max(PL, Math.min(bx + 4, W - PR - 72)), y: PT + 12, fill: "#d7e3f4", "font-size": 11,
            "font-weight": 600, stroke: "var(--panel)", "stroke-width": 3, "paint-order": "stroke", "pointer-events": "none" }, "0轴 " + comparisonDate, "comparison-baseline-label");
          svg.appendChild(baselineLine); svg.appendChild(baselineLabel);
        }
      }
      svg.appendChild(dateCursor);
      svg.insertBefore(closeGroup, dateCursor);
      svg.insertBefore(priceLevelGroup, dateCursor);
      svg.insertBefore(referenceRootGroup, dateCursor);
      updateCloseLines();
      if (cursorKeyboard || cursorWasVisible) showChartCursor(bars[cursorBarIndex]);
      syncPlaybackControls();
      syncBaselineSpan();
    }
    function syncBaselineSpan() {
      const baselineDate = stockComparison?.getBaselineDate?.() || "";
      const context = card.getComparisonContext();
      const resolved = window.resolveBaselineStatisticsAnchor(context, baselineDate);
      const bar = cursorBarIndex !== null && dateCursor.getAttribute("display") === "inline" ? bars[cursorBarIndex] : null;
      baselineStatistics.sync({ active: !industryPaused && isChartView() && app.querySelector(".stock-view") === card,
        stale: app.getAttribute("aria-busy") === "true", baselineDate, anchorDate: resolved.at?.slice(0, 10) || "", error: resolved.error,
        cursor: bar ? { at: bar.date + " " + bar.time, pinned: cursorKeyboard } : null,
        stocks: [stock], currentStock: stock, reference: stock.key, adjust: context.adjust, syntheticBaseline: context.baselineDate });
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
    function zigzagCursorReadout(bar) {
      const line = indicatorData.overlays.find(line => line.key === "zigzag"), pivot = line?.pivotByBar[bar?.i];
      const anchor = bars[pivot?.index];
      if (!anchor || !Number.isFinite(pivot.value) || pivot.value <= 0 || !Number.isFinite(bar?.c) || bar.c <= 0) {
        return '<span data-zigzag-change-pct="">ZigZag 距转向点涨跌幅 —（暂无有效转向点或价格缺失）</span>';
      }
      const change = (bar.c / pivot.value - 1) * 100;
      if (!Number.isFinite(change)) return '<span data-zigzag-change-pct="">ZigZag 距转向点涨跌幅 —（价格无效）</span>';
      const confirmed = bars[pivot.confirmedAt], retrospective = pivot.confirmedAt > bar.i;
      const detail = `转向点 ${anchor.date} ${anchor.time} · ${line.priceSource} ${pivot.value.toFixed(2)} → 收盘 ${bar.c.toFixed(2)}`;
      const title = `${bar.date} ${bar.time}；${detail}；涨跌幅＝（当前收盘价÷转向点价格−1）×100%。转向点确认于${confirmed.date} ${confirmed.time}。${retrospective ? "该转向点在光标时点之后确认，按当前图形回溯显示。" : ""}待确认末段不作为转向点；断档后重新寻找，不跨段引用。`;
      return `<span data-zigzag-pivot-index="${pivot.index}" data-zigzag-change-pct="${change}" title="${escapeHTML(title)}">ZigZag 距转向点涨跌幅 <b class="${direction(change)}">${signed(change)}%</b> · ${escapeHTML(detail)}${retrospective ? "（回溯确认）" : ""}</span>`;
    }
    function updateMainLegend(bar = windowBars.findLast(row => selected.has(row.time))) {
      for (const node of card.querySelectorAll("[data-main-value]")) {
        const value = indicatorData.overlays.find(line => line.key === node.dataset.mainValue)?.values[bar?.i];
        node.textContent = Number.isFinite(value) ? value.toFixed(2) : "—";
        node.title = bar ? bar.date + " " + bar.time : "无已显示K线";
      }
      const zigzag = card.querySelector("[data-zigzag-cursor-return]");
      if (zigzag) zigzag.innerHTML = zigzagCursorReadout(bar);
    }
    function showChartCursor(bar, point) {
      if (!bar || !selected.has(bar.time) || !chartGeometry || bar.i < windowBars[0].i || bar.i > windowBars.at(-1).i) { hideChartCursor(); return; }
      const resetTooltipScroll = cursorBarIndex !== bar.i || tip.style.display === "none";
      if (cursorBarIndex !== bar.i) cursorTradeIds = [];
      const pointedTrade = point?.target?.closest?.("[data-trading-marker], [data-trading-return]");
      if (pointedTrade) cursorTradeIds = (pointedTrade.dataset.tradingTrades || pointedTrade.dataset.tradingTrade || "").split(",").map(Number);
      cursorBarIndex = bar.i;
      updateMainLegend(bar);
      updateCloseLines(bar);
      updatePriceLevels(bar);
      syncPlaybackControls();
      syncStatisticsSummary(bar);
      syncCandleMetrics(bar);
      const cursorX = chartGeometry.left + (bar.i - chartGeometry.firstIndex + .5) * chartGeometry.slot;
      const labelWidth = Math.min(128, chartGeometry.right - chartGeometry.left);
      const labelX = Math.max(chartGeometry.left, Math.min(cursorX - labelWidth / 2, chartGeometry.right - labelWidth));
      dateCursor.setAttribute("display", "inline");
      syncBaselineSpan();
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
      const colorReference = displayReferences[bar.i];
      if (["engulfing", "stageShock", "candlePattern"].includes(colorReference.kind)) card.querySelector(".candle-pattern-readout").textContent = candlePatternLabel(colorReference);
      const openingComparison = Object.hasOwn(colorReference, "comparisonValue"), colorChange = colorReferenceChange(bar.c, colorReference);
      if (colorReference.kind === "amplitudeVsChange") card.querySelector(".amplitude-change-readout").textContent = amplitudeChangeLabel(colorReference, stock.periodStarts);
      if (colorReference.kind === "volumePattern") card.querySelector(".volume-pattern-readout").textContent = volumePatternLabel(colorReference);
      if (colorReference.kind === "priceLevelBreak") card.querySelector(".price-level-color-legend").textContent = priceLevelColorLabel(colorReference);
      else if (Object.hasOwn(colorReference, "fixedColor")) card.querySelector(".extrema-color-legend").textContent = extremaColorLabel(colorReference, period);
      if (Object.hasOwn(colorReference, "stageType")) {
        const range = colorReference.stageRange;
        card.querySelector(".stage-color-legend").textContent = colorReference.label + " · 范围" + range.min + "—" + range.max
          + indicators.recordUnit(period) + " · " + stageComparisonLabel(colorReference, period);
      }
      if (Object.hasOwn(colorReference, "maValue")) card.querySelector(".ma-color-legend").textContent = maColorLabel(colorReference);
      if (Object.hasOwn(colorReference, "regressionValue")) card.querySelector(".regression-color-legend").textContent = regressionColorLabel(colorReference);
      if (colorReference.kind === "bodyChangeVsChange") {
        const label = bodyChangeColorLabel(colorReference, stock.periodStarts);
        card.querySelector(".body-change-color-legend").textContent = label;
        chartSettingsRoot.querySelector(".color-body-change-readout").textContent = label;
      }
      const colorBasis = ["engulfing", "stageShock", "candlePattern"].includes(colorReference.kind) ? "<br>配色：" + candlePatternLabel(colorReference)
        : colorReference.kind === "priceLevelBreak" ? "<br>配色：" + priceLevelColorLabel(colorReference)
        : Object.hasOwn(colorReference, "fixedColor") ? "<br>配色：" + extremaColorLabel(colorReference, period)
        : colorReference.kind === "amplitudeVsChange" ? "<br>配色：" + amplitudeChangeLabel(colorReference, stock.periodStarts) + "<br>规则：" + amplitudeChangeRuleLabel()
        : colorReference.kind === "volumePattern" ? "<br>配色：" + volumePatternLabel(colorReference) + "<br>规则：" + volumePatternRuleLabel()
        : colorReference.kind === "bodyChangeVsChange" ? "<br>配色：" + bodyChangeColorLabel(colorReference, stock.periodStarts)
        : colorReference.kind === "regression" ? "<br>配色：" + regressionColorLabel(colorReference)
          + " · " + colorReference.comparisonLabel + (colorReference.comparisonValue === null ? "缺失" : " " + colorReference.comparisonValue.toFixed(2))
          + (colorReference.regressionBasis === "slope" ? " · 前根回归值 " + (colorReference.regressionPrevious === null ? "—" : colorReference.regressionPrevious.toFixed(2)) : "")
        : colorReference.kind === "gapContext" ? "<br>配色：跳空缺口 · " + (colorReference.gap
        ? "缺口 " + colorReference.gap.rank + " · " + colorReference.gap.date + " " + colorReference.gap.time
          + " · " + (colorReference.gap.direction === "up" ? "向上" : "向下")
          + " · 缺口" + (colorReference.side === "before" ? "前" : "后") + "第" + colorReference.distance + "根"
        : "当前窗口缺口列表范围外（灰色）")
        : Object.hasOwn(colorReference, "maValue") ? "<br>配色：" + maColorLabel(colorReference)
        : Object.hasOwn(colorReference, "stageType") ? "<br>阶段配色：" + colorReference.label
        + " · " + stageComparisonLabel(colorReference, period)
        : Object.hasOwn(colorReference, "trend") ? "<br>配色基准：" + colorReference.label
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
      const indicatorTip = indicatorRows.map(row => "<br><span class=\"indicator-tip\">" + escapeHTML(row) + "</span>").join("")
        + (chartSettings.overlays.includes("zigzag") ? '<br><span class="indicator-tip">' + zigzagCursorReadout(bar) + "</span>" : "");
      const marker = markerForDate(period === "cycle" ? barKey(bar) : bar.date);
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
      const customLines = (customTimeMarkers?.getMarkers(stock.key, bars, { period, periodStarts: stock.periodStarts, cycles: stock.cycles, cycleContext: stock.cycleContext }) || []).filter(marker => marker.index === bar.i);
      const customTip = customLines.length ? '<br><span class="custom-time-marker-tip">' + customLines.map(marker => escapeHTML(marker.title)).join("<br>") + "</span>" : "";
      const candleTip = `开 ${bar.o.toFixed(2)}　高 ${bar.h.toFixed(2)}<br>低 ${bar.l.toFixed(2)}　收 ${bar.c.toFixed(2)}<br>${yesterday}${colorBasis}<br>本根涨跌 ${signed((bar.c - bar.o) / bar.o * 100)}%　量 ${fmtVol(bar.v)} 股${indicatorTip}${recordTip}${reference}${statisticsTip}${eventTip}${customTip}`;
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
      event.preventDefault(); toggleChartFullscreen(fullscreenButton);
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
    card.pause = () => { subSeriesIsolation.clear(); stopPlayback(); industryPaused = true; baselineStatistics.stop(); industryBreadth.stop(); listBreadth.stop(); listSyncStamp = null; hideChartCursor(); dailyReturns.pause(); };
    card.syncVisibility = () => { if (activeView === "quotes") { card.pause(); return; } industryPaused = false; mountInformation(); zoomWindow(sharedWindowDays, 1, false); dailyReturns.resume(); scheduleRender(); };
    card.syncComparisonBaseline = () => scheduleRender();
    card.syncPriceScale = scheduleRender;
    card.syncReferenceMarkers = () => { syncSubSeriesContexts(); syncReferenceControls(); scheduleRender(); };
    card.getCursorTime = () => {
      const bar = cursorBarIndex !== null && dateCursor.getAttribute("display") === "inline" ? bars[cursorBarIndex] : windowBars.findLast(row => selected.has(row.time));
      return bar ? bar.date + " " + bar.time : null;
    };
    card.syncStatisticsStatus = syncStatisticsStatus;
    card.setTradingResult = (value, display) => { if (value !== tradingResult) { tip.scrollTop = 0; cursorTradeIds = []; } tradingResult = value; if (display) tradingDisplay = { ...display }; scheduleRender(); };
    card.focusBar = index => {
      stopPlayback();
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
    card.dispose = () => { stopPlayback(); baselineStatistics.dispose(); industryBreadth.stop(); listBreadth.stop(); information.remove(); dailyReturns.dispose(); document.removeEventListener("pointerdown", onLegendPointerDown, true); resizeObserver.disconnect(); document.removeEventListener("fullscreenchange", onFullscreenChange); document.removeEventListener("visibilitychange", pauseHiddenPlayback); window.removeEventListener("pagehide", pausePagePlayback); window.removeEventListener("pointermove", onMainPanePointerMove); window.removeEventListener("pointerup", endMainPaneResize); window.removeEventListener("pointercancel", endMainPaneResize); mainPaneResize = null; plot.classList.remove("resizing-main"); document.documentElement.classList.remove("resizing-main-pane"); if (renderFrame !== null) cancelAnimationFrame(renderFrame); };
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
      if (isIndexCategory(category) || isIndexKey(activeKey) || isIndexKey(comparisonStockKey) || [...comparisonAddedStocks].some(isIndexKey) || [...listAdditions.values()].some(keys => [...keys].some(isIndexKey)) || hasFavoriteIndices() || researchBasket?.keys().some(isIndexKey)) await loadIndustryIndices();
      const validCodes = new Set([...stocks, ...marketIndices, ...industryIndices, ...conceptIndices, ...customIndices].map(stock => stock.key));
      for (const key of comparisonAddedStocks) if (!validCodes.has(key) && (!isIndexKey(key) || industryIndicesState === "ready")) comparisonAddedStocks.delete(key);
      if (!stocks.length) throw new Error("通达信目录暂无 A 股，请更新通达信股票列表。");
      for (const view of views.values()) view.dispose?.();
      views.clear();
      search.disabled = false;
      if (activeView === "quotes") await loadGroups(); else loadGroups();
      if (["resonance", "customIndices"].includes(category)) void loadBankResonance();
      stockMarketCounts = catalog.meta?.counts || {};
      const initial = instrumentForKey(activeKey) ? activeKey : stocks.some(s => s.key === "002407") ? "002407" : stocks[0].key;
      page = savedListPage ?? Math.max(0, Math.floor(filteredStocks().findIndex(s => s.key === initial) / PAGE_SIZE));
      savedListPage = null;
      if (activeView === "trading") showView("trading", { runAll: true });
      if (activeView !== "quotes") await selectStock(initial, false, false);
      else activeKey = initial;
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
  function selectCategory(next, keepGroupSearch = false) {
    category = next;
    if (isIndexCategory(next) || next === "favorites" && [...favorites].some(isSyntheticKey)) applyDefaultIndustryBaseline();
    if (activeView === "comparison" && next === "industryIndices" && industryIndexType !== "original" && /^\d+$/.test(selectedBasePeriod())) changeTimeframe("day");
    if (isOtherCategory(next)) otherCategory = next;
    if (isIndexCategory(category) && industryIndicesState === "idle") loadIndustryIndices();
    if (["resonance", "customIndices"].includes(category) && bankResonanceState === "idle") loadBankResonance();
    if (!keepGroupSearch) groupSearch.value = "";
    for (const tab of document.querySelectorAll("[data-category]")) tab.setAttribute("aria-pressed", String(tab.dataset.category === category));
    renderGroupControls(); filterNavigation();
  }
  function stepListCategory(step) {
    const categories = [...document.querySelectorAll("[data-category]")].map(button => button.dataset.category);
    const next = categories[(categories.indexOf(category) + step + categories.length) % categories.length];
    selectCategory(next, next === "favorites");
  }
  function stepFavoriteGroup(step) {
    favoriteStore.select((favoriteStore.active + step + favoriteStore.groups.length) % favoriteStore.groups.length);
    favoritesChanged(); selectCategory("favorites", true); favoriteManager?.sync();
  }
  for (const button of document.querySelectorAll("[data-category]")) {
    button.addEventListener("click", () => selectCategory(button.dataset.category, button.hasAttribute("data-navigation-tab")));
  }
  document.getElementById("stock-other-tab").addEventListener("click", () => { if (["favorites", "resonance"].includes(category)) selectCategory(otherCategory, true); });
  document.querySelector(".stock-navigation-tabs").addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const buttons = [...document.querySelectorAll("[data-navigation-tab]")], current = buttons.indexOf(event.target);
    if (current < 0) return;
    event.preventDefault(); event.stopPropagation();
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[index].click(); buttons[index].focus({ preventScroll: true });
  });
  groupSearch.addEventListener("input", renderGroupControls);
  groupSelect.addEventListener("change", () => {
    groupSelections.set(category, groupSelect.value); renderGroupControls(); filterNavigation();
  });
  document.getElementById("resonance-group").addEventListener("change", event => {
    if (!isResonanceGroup(event.target.value)) return;
    bankResonanceGroup = event.target.value;
    renderBankResonanceControls(); filterNavigation(); queuePreferenceSave();
  });
  document.getElementById("refresh-bank-resonance").addEventListener("click", refreshBankResonance);
  document.getElementById("cancel-bank-resonance").addEventListener("click", async () => {
    const id = bankResonanceTask?.id;
    if (!id) return;
    try { await requestData(`/api/indicator-stats/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }); }
    catch (error) { bankResonanceError = "取消银行共振刷新失败：" + error.message; renderBankResonanceControls(); }
  });
  document.getElementById("comparison-added-clear").addEventListener("click", () => { comparisonAddedStocks.clear(); filterNavigation(); queuePreferenceSave(); });
  document.getElementById("reload-groups").addEventListener("click", loadGroups);
  function invalidateIndustryViews() {
    selectionVersion++; selectionRequest?.abort();
    for (const [key, view] of views) if (isSyntheticKey(key.split(":")[0])) { view.dispose?.(); views.delete(key); summaries.delete(key); }
    stockComparison?.waitForContext();
  }
  document.getElementById("industry-index-type").addEventListener("change", event => {
    industryIndexType = event.target.value; page = 0; renderNavigation(); renderComparisonPicker();
    if (activeView === "comparison" && industryIndexType !== "original" && /^\d+$/.test(selectedBasePeriod())) changeTimeframe("day");
    stockComparison?.contextChanged(); queuePreferenceSave();
  });
  document.getElementById("apply-industry-baseline").addEventListener("click", async () => {
    const date = document.getElementById("industry-baseline-date").value;
    if (!industryCalendar.includes(date)) { industryBaselineError = "基准日期须为已收盘交易日；已应用日期保持不变。"; renderNavigation(); return; }
    if (date === industryBaselineDate) { industryBaselineError = ""; renderNavigation(); return; }
    industryBaselineDate = date; industryBaselineError = "";
    invalidateIndustryViews(); renderNavigation(); queuePreferenceSave();
    if (activeKey && activeView !== "quotes") await selectStock(activeKey, false, false, true);
    stockComparison?.contextChanged();
  });
  document.getElementById("cancel-industry-task").addEventListener("click", async () => {
    await Promise.all([...industryTasks.values()].filter(task => task.id).map(task => requestClient.request("/api/indicator-stats/jobs/" + task.id + "/cancel", { method: "POST", body: {} })));
  });
  document.getElementById("reload-industry-indices").addEventListener("click", async () => {
    await loadIndustryIndices();
    if (category === "industryIndices" && industryIndexType !== "original") {
      invalidateIndustryViews();
      if (activeKey && activeView !== "quotes") await selectStock(activeKey, true, false, true);
      stockComparison?.contextChanged();
    }
  });
  document.getElementById("favorite-current").addEventListener("click", () => toggleFavorite(activeKey));
  document.getElementById("basket-current-stock")?.addEventListener("click", () => {
    const currentKey = activeView === "quotes" ? quoteTable?.getSelected() : activeView === "comparison" ? stockComparison?.getHighlighted() : activeKey;
    if (instrumentForKey(currentKey)) researchBasket?.toggle(currentKey);
  });
  document.getElementById("stock-nav-settings-toggle")?.addEventListener("click", () => {
    const open = document.getElementById("stock-navigation").classList.toggle("is-settings-open");
    document.getElementById("stock-nav-settings-toggle").setAttribute("aria-expanded", String(open));
  });
  document.getElementById("workbench-health-pill")?.addEventListener("click", () => {
    if (activeView === "quotes") return;
    selectToolTab("primary");
    if (narrowLayout) openMobileSidebar("right");
    else if (!sidebarVisibility.right) toggleSidebar("right");
    const statusDetails = document.getElementById("data-status");
    if (statusDetails) { statusDetails.hidden = false; statusDetails.open = true; statusDetails.scrollIntoView({ block: "nearest" }); }
  });
  document.getElementById("clear-list-additions").addEventListener("click", () => {
    listAdditions.delete(currentListId()); saveListAdditions(); filterNavigation();
  });
  document.getElementById("import-watchlist").addEventListener("click", () => {
    favoriteStore.add(tdxWatchlist); favoritesChanged();
  });
  document.getElementById("clear-list-filters").addEventListener("click", () => {
    category = "all";
    otherCategory = "all";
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
    if (activeView === "quotes") { quoteTable.syncScope(); queuePreferenceSave(); return; }
    indicatorStatistics?.settingsChanged();
    maBullStatistics?.syncAdjustment?.();
    chartStatisticsMarkers?.contextChanged();
    renderNavigation();
    if (activeKey) {
      const selected = activeKey, mode = adjustment;
      Promise.resolve(selectStock(activeKey, false, isChartView())).then(() => { if (fromPointer && selected === activeKey && mode === adjustment) focusChart(origin); });
    }
  });
  document.getElementById("refresh-stock").addEventListener("click", () => { if (activeView === "quotes") quoteTable.refresh(); else if (activeView === "comparison") stockComparison.refresh(); else if (activeKey) selectStock(activeKey, true); });
  document.getElementById("show-shortcuts").addEventListener("click", () => { researchBasket?.close(); shortcutHelp.showModal(); });
  document.getElementById("stats-shortcuts").addEventListener("click", () => { researchBasket?.close(); shortcutHelp.showModal(); });
  for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => button.dataset.view === "quotes" ? enterQuotes() : showView(button.dataset.view, { runAll: button.dataset.view === "trading" }));
  function selectStatisticsTab(next) {
    statisticsTab = next;
    try { localStorage.setItem("kline30.statistics-tab.v1", next); } catch { }
    showView("statistics", { statisticsUserAction: true });
  }
  for (const button of document.querySelectorAll("[data-statistics-tab]")) button.addEventListener("click", () => selectStatisticsTab(button.dataset.statisticsTab));
  document.querySelector(".statistics-tabs").addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = ["slots", "indicators", "segments", "ma-bull"];
    event.preventDefault();
    const nextIdx = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : (tabs.indexOf(statisticsTab) + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
    selectStatisticsTab(tabs[nextIdx]);
    document.querySelector(`[data-statistics-tab="${statisticsTab}"]`).focus();
  });
  document.getElementById("close-shortcuts").addEventListener("click", () => shortcutHelp.close());
  // All letter actions and numbered entry points live at the global keyboard entry.
  const chartViews = ["chart", "trading"], allViews = [...chartViews, "comparison", "statistics", "quotes"];
  const ALT_SHORTCUTS = [
    { key: "a", legacy: "a", views: [...chartViews, "statistics"], statistics: "slots" },
    { key: "h", legacy: "h", views: chartViews },
    { key: "r", legacy: "r", views: allViews },
    { key: "m", legacy: "m", views: chartViews, reverse: true },
    { key: "c", legacy: "c", views: [...chartViews, "statistics"], reverse: chartViews, statistics: "slots" },
    { key: "t", legacy: "t", views: chartViews },
    { key: "p", legacy: "p", views: ["chart"], reverse: true },
    { key: "v", legacy: "v", views: allViews },
    { key: "j", legacy: "j", views: ["trading"] },
    { key: "k", legacy: "k", views: ["trading"] },
    { key: "x", legacy: "x", views: ["statistics"], statistics: "slots" },
    { key: "q", views: allViews, run: () => toggleSidebar("left") },
    { key: "o", views: allViews, run: () => toggleSidebar("right") },
    { key: "i", views: chartViews, run: () => openParameters() },
    { key: "w", views: chartViews, legacy: "f" },
    { key: "b", views: chartViews, legacy: "d" },
    { key: "b", views: ["statistics"], legacy: "b", statistics: "slots" },
    { key: "n", views: chartViews, legacy: "i", reverse: true },
    { key: "u", views: chartViews, legacy: "b", reverse: true },
    { key: "y", views: ["statistics"], legacy: "g", statistics: "slots" },
    { key: "l", views: allViews, reverse: true, run: shift => stepListCategory(shift ? -1 : 1) },
    { key: "g", views: allViews, reverse: true, run: shift => stepFavoriteGroup(shift ? -1 : 1) },
    { key: "s", views: chartViews, run: () => openParameters(false, true) }
  ];
  const FUNCTION_COMMANDS = [
    { number: "1", label: "行情分析", view: "chart" },
    { number: "2", label: "股票对比", view: "comparison" },
    { number: "3", label: "策略回测", view: "trading" },
    { number: "4", label: "时段统计", statistics: "slots" },
    { number: "5", label: "指标统计", statistics: "indicators" },
    { number: "6", label: "当前自选组", category: "favorites" },
    { number: "7", label: "大盘指数列表", category: "marketIndices" },
    { number: "8", label: "行业指数列表", category: "industryIndices" },
    { number: "9", label: "概念指数列表", category: "conceptIndices" }
  ];
  function isKeyboardEditor(target) {
    if (!(target instanceof Element)) return false;
    const control = target.closest("input, textarea, select, [role='textbox'], [role='combobox']");
    return Boolean(control && !control.matches("input[type='checkbox'], input[type='radio'], input[type='range'], input[type='button'], input[type='submit'], input[type='reset'], input[type='color'], input[type='file']")
      || target.isContentEditable || target.closest("[contenteditable]") && target.closest("[contenteditable]").getAttribute("contenteditable") !== "false");
  }
  function revealStockNavigation() {
    if (isChartFullscreen()) { fullscreenNavigationOpen = true; renderLayout(); stockSearchWindow.bringToFront(); return; }
    if (narrowLayout) { if (mobileSidebar !== "left") openMobileSidebar("left"); }
    else if (!sidebarVisibility.left) toggleSidebar("left");
  }
  async function openStockListSearch() {
    if (document.fullscreenElement && !isChartFullscreen()) {
      try { await document.exitFullscreen(); } catch { return; }
    }
    globalStockSearch.close({ focus: false });
    revealStockNavigation();
    search.focus({ preventScroll: true }); search.select();
  }
  const V3_COMMANDS = [
    { number: "1", label: "市场雷达（时段热力 / 指标广度 / 指数分段）", view: "statistics" },
    { number: "2", label: "选股扫描（经典形态 / 共振 / 报价筛选）", view: "quotes" },
    { number: "3", label: "个股精研（多周期K线 / 筹码 / 交易节奏）", view: "chart" },
    { number: "4", label: "同图对比（累计收益 / 过滤基准线）", view: "comparison" },
    { number: "5", label: "策略实验（35+ 模板 / 正反向检验）", view: "trading" }
  ];
  researchBasket = window.createResearchBasket?.({
    button: document.getElementById("workbench-basket-toggle"),
    countEl: document.getElementById("workbench-basket-count"),
    popover: document.getElementById("research-basket-popover"),
    getInstrument: key => instrumentForKey(key),
    onOpenStock: key => { if (instrumentForKey(key)) selectStock(key); },
    onSendComparison: keys => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) if (instrumentForKey(k)) comparisonAddedStocks.add(k);
      showView("comparison"); queuePreferenceSave();
    },
    onAddFavorites: keys => {
      const allowed = new Set(favoriteInstruments().map(stock => stock.key));
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => allowed.has(k));
      if (list.length) { favoriteStore.add(list); favoritesChanged(); loadStatus.textContent = `已将篮子中 ${list.length} 项标的加入${favoriteStore.current.name}`; }
    },
    onChange: () => { syncBasketCurrentButton(); marketStatistics?.syncBasket?.(); stockComparison?.syncBasket?.(); },
    escapeHTML
  });
  globalStockSearch = window.createGlobalStockSearch({ root: document.getElementById("global-stock-search"),
    getInstruments: searchInstruments, getFavorites: () => favorites, toggleFavorite,
    getSummary: key => summaries.get(stockCacheKey(key)), typeLabel: instrumentTypeLabel,
    catalogStatus: () => ({ state: industryIndicesState, error: industryIndicesError }),
    ensureCatalog: () => { if (industryIndicesState === "idle") loadIndustryIndices({ catalogOnly: true }); },
    retryCatalog: () => loadIndustryIndices({ catalogOnly: true }),
    commands: [...V3_COMMANDS, ...FUNCTION_COMMANDS.filter(c => Number(c.number) >= 6)],
    onCommand: async cmd => {
      if (!cmd || commandUnavailable()) return;
      if (document.fullscreenElement) {
        try { await document.exitFullscreen(); } catch { return; }
      }
      if (commandUnavailable()) return;
      if (cmd.view === "quotes") enterQuotes();
      else if (cmd.view) showView(cmd.view, { runAll: cmd.view === "trading" });
      else if (cmd.statistics) selectStatisticsTab(cmd.statistics);
      else if (cmd.category) { search.value = ""; selectCategory(cmd.category, true); revealStockNavigation(); }
    },
    keysEnabled: () => shortcutsEnabled.checked && !document.querySelector("dialog[open]"),
    onVisibilityChange: open => { if (open) researchBasket?.close(); renderLayout(); },
    restoreFocus: target => {
      if (target?.isConnected && !target.closest("[hidden], [inert]")) target.focus({ preventScroll: true });
      else if (!focusChart()) document.getElementById("toggle-global-search").focus({ preventScroll: true });
    },
    onConfirm: key => {
      const origin = document.activeElement;
      const action = activeView === "comparison" ? selectComparisonStock(key, { keepNavigationOpen: true })
        : activeView === "quotes" ? openQuoteStock(key, { preserveNavigation: true })
        : activeKey === key && isChartView() && app.getAttribute("aria-busy") !== "true" ? null
        : selectStock(key, false, true, false, { keepNavigationOpen: true });
      Promise.resolve(action).then(() => { focusChart(origin); queuePreferenceSave(); });
    }
  });
  document.getElementById("toggle-global-search").addEventListener("click", () => {
    if (globalStockSearch.isOpen) globalStockSearch.close(); else globalStockSearch.open();
  });
  function startStockTyping(event, composing) {
    if (!composing) event.preventDefault();
    if (!event.repeat) globalStockSearch.open(composing ? "" : event.key);
  }

  const functionDialog = document.getElementById("function-commands"), commandInput = document.getElementById("function-command-input");
  const commandResults = document.getElementById("function-command-results"), commandStatus = document.getElementById("function-command-status");
  let commandOrigin = null, commandSelection = -1, commandNavigated = false, commandExecuting = false, commandEnterHeld = false, commandVersion = 0;
  function commandUnavailable() {
    if (!shortcutsEnabled.checked) return "键盘快捷键已关闭";
    if (!stocks.length || loading || search.disabled || app.getAttribute("aria-busy") === "true") return "行情载入中，请稍候";
    return "";
  }
  function matchingCommands() { return FUNCTION_COMMANDS.filter(command => command.number.startsWith(commandInput.value.trim())); }
  function renderFunctionCommands() {
    const matches = matchingCommands(), reason = commandUnavailable();
    if (commandSelection >= matches.length) commandSelection = matches.length - 1;
    commandResults.innerHTML = matches.map((command, index) => `<button type="button" role="option" id="function-command-${command.number}" data-function-command="${command.number}" tabindex="-1" aria-selected="${index === commandSelection}" aria-disabled="${Boolean(reason)}"><kbd>.${command.number}</kbd><span>${command.label}${reason ? `<small>${reason}</small>` : ""}</span></button>`).join("");
    commandInput.setAttribute("aria-expanded", "true");
    if (matches[commandSelection]) commandInput.setAttribute("aria-activedescendant", "function-command-" + matches[commandSelection].number);
    else commandInput.removeAttribute("aria-activedescendant");
    commandStatus.textContent = reason || (!matches.length ? "没有匹配的编号，请修改输入。" : "输入编号后按 Enter；也可用 ↑ / ↓ 选择，Esc 取消。");
  }
  function closeFunctionCommands(restoreFocus = true) {
    commandVersion++;
    commandInput.setAttribute("aria-expanded", "false");
    functionDialog.close();
    document.body.append(functionDialog);
    if (restoreFocus) {
      if (commandOrigin?.isConnected) commandOrigin.focus({ preventScroll: true });
      else if (!focusChart()) document.querySelector(`[data-view="${activeView}"]`).focus({ preventScroll: true });
    }
  }
  function openFunctionCommands() {
    researchBasket?.close();
    commandVersion++;
    commandOrigin = document.activeElement; commandInput.value = ""; commandSelection = -1; commandNavigated = false;
    (document.fullscreenElement || document.body).append(functionDialog);
    renderFunctionCommands(); functionDialog.showModal(); commandInput.focus();
  }
  document.getElementById("open-function-commands").addEventListener("click", openFunctionCommands);
  async function executeFunctionCommand(command) {
    if (!command || commandExecuting) return;
    const reason = commandUnavailable();
    if (reason) { renderFunctionCommands(); return; }
    const version = commandVersion;
    commandExecuting = true; functionDialog.setAttribute("aria-busy", "true");
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      if (!functionDialog.open || version !== commandVersion) return;
      if (commandUnavailable()) { renderFunctionCommands(); return; }
      closeFunctionCommands(false);
      if (command.view) document.querySelector(`[data-view="${command.view}"]`).click();
      else if (command.statistics) document.querySelector(`[data-statistics-tab="${command.statistics}"]`).click();
      else {
        search.value = ""; selectCategory(command.category, true); revealStockNavigation();
        document.querySelector(command.category === "favorites" ? "#stock-favorites-tab" : "#stock-other-tab").focus({ preventScroll: true });
      }
      if (command.view || command.statistics) {
        if (!focusChart()) document.querySelector(command.statistics ? `[data-statistics-tab="${command.statistics}"]` : `[data-view="${command.view}"]`).focus({ preventScroll: true });
      }
    } catch { commandStatus.textContent = "暂时无法退出全屏，请退出后重试。"; }
    finally { commandExecuting = false; functionDialog.setAttribute("aria-busy", "false"); }
  }
  commandInput.addEventListener("input", () => { commandSelection = -1; commandNavigated = false; renderFunctionCommands(); });
  commandResults.addEventListener("click", event => {
    const button = event.target.closest("[data-function-command]");
    if (button) executeFunctionCommand(FUNCTION_COMMANDS.find(command => command.number === button.dataset.functionCommand));
  });
  document.getElementById("close-function-commands").addEventListener("click", () => closeFunctionCommands());
  functionDialog.addEventListener("cancel", event => { event.preventDefault(); closeFunctionCommands(); });
  functionDialog.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Tab") {
      const controls = [...functionDialog.querySelectorAll("button, input")].filter(node => !node.disabled && node.tabIndex >= 0);
      const boundary = event.shiftKey ? controls[0] : controls.at(-1);
      if (document.activeElement === boundary || !controls.includes(document.activeElement)) {
        event.preventDefault(); (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }
    } else if (event.key === "Escape") { event.preventDefault(); closeFunctionCommands(); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); const matches = matchingCommands();
      commandSelection = matches.length ? (commandSelection < 0 ? event.key === "ArrowDown" ? 0 : matches.length - 1
        : (commandSelection + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length) : -1;
      commandNavigated = true; renderFunctionCommands();
      document.getElementById("function-command-" + matches[commandSelection]?.number)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat || commandEnterHeld) return;
      commandEnterHeld = true;
      if (event.target === document.getElementById("close-function-commands")) { closeFunctionCommands(); return; }
      const command = commandNavigated ? matchingCommands()[commandSelection]
        : FUNCTION_COMMANDS.find(item => item.number === commandInput.value.trim());
      if (command) executeFunctionCommand(command);
      else commandStatus.textContent = "请输入准确编号，或用 ↑ / ↓ 选择功能。";
    }
  });
  document.addEventListener("keyup", event => { if (event.key === "Enter") commandEnterHeld = false; });
  window.addEventListener("blur", () => { commandEnterHeld = false; });
  document.addEventListener("keydown", event => { if (commandEnterHeld && event.key === "Enter" && event.repeat) event.preventDefault(); }, true);
  new MutationObserver(() => { if (functionDialog.open) renderFunctionCommands(); }).observe(app, { attributes: true, attributeFilter: ["aria-busy"] });
  document.addEventListener("keydown", event => {
    if (!shortcutsEnabled.checked || shortcutHelp.open || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === "Process") return;
    if (event.key !== " " && event.key !== "Backspace") return;
    const target = event.target;
    if (event.key === " " && target instanceof Element && target.matches("input[type='checkbox'], input[type='radio']")) return;
    if (isKeyboardEditor(target) || (target instanceof Element && target.closest("button, a, summary, [role='button'], [role='tablist']"))) return;
    event.preventDefault();
  }, true);
  document.addEventListener("keydown", event => {
    if ((event.ctrlKey !== event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k"
      && shortcutsEnabled.checked && !event.isComposing && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      if (!event.repeat) { if (globalStockSearch.isOpen) globalStockSearch.close(); else globalStockSearch.open(); }
      return;
    }
    if (activeView === "trading" && !event.defaultPrevented && shortcutsEnabled.checked && (event.ctrlKey !== event.metaKey) && !event.altKey && !event.shiftKey
      && event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !document.querySelector("dialog[open]") && (!mobileSidebar || mobileSidebar === "right")) {
      event.preventDefault(); if (!event.repeat) tradingSystem?.run(); return;
    }
    const combinationKey = event.key === "Process" ? event.code : event.key;
    const cursorCombination = (event.ctrlKey !== event.metaKey) && !event.altKey
      && (["ArrowLeft", "ArrowRight"].includes(combinationKey) || (!event.shiftKey && ["Home", "End"].includes(combinationKey)));
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      const target = event.target;
      if (event.defaultPrevented || !shortcutsEnabled.checked || !stocks.length || loading || search.disabled
        || event.isComposing || event.keyCode === 229 || event.key === "Process"
        || app.getAttribute("aria-busy") === "true" || document.querySelector("dialog[open]") || isKeyboardEditor(target)) return;
      const letter = event.key.toLowerCase();
      const binding = ALT_SHORTCUTS.find(item => item.key === letter && item.views.includes(activeView)
        && (activeView !== "statistics" || !item.statistics || item.statistics === statisticsTab || (item.statistics === "slots" && statisticsTab === "segments"))
        && (!event.shiftKey || item.reverse === true || item.reverse?.includes(activeView)));
      const pane = !event.shiftKey && /^[1-9]$/.test(event.key) && isChartView() && activeKey;
      if (mobileSidebar && !pane && !["q", "o", "l", "g", "s"].includes(letter)) return;
      if (!binding && !pane) return;
      event.preventDefault();
      if (!event.repeat) {
        if (pane) toggleSubPane(Number(event.key));
        else if (binding.run) binding.run(event.shiftKey);
        else runViewShortcut(binding.legacy, event.shiftKey);
      }
      return;
    }
    if (event.defaultPrevented || event.altKey || ((event.ctrlKey || event.metaKey) && !cursorCombination)) return;
    const target = event.target;
    const control = target instanceof Element ? target.closest("input, textarea, select, [role='textbox'], [role='combobox']") : null;
    const editable = isKeyboardEditor(target);
    const composing = event.isComposing || event.keyCode === 229 || event.key === "Process";
    if (document.querySelector("dialog[open]") && !shortcutHelp.open) return;
    if (event.key === "F6" && !event.shiftKey && !composing && !editable && !shortcutHelp.open && shortcutsEnabled.checked && !loading && stocks.length) {
      event.preventDefault(); enterQuotes(); return;
    }
    if (!shortcutHelp.open && shortcutsEnabled.checked && !editable && !event.ctrlKey && !event.metaKey) {
      const imeLetter = composing && (/^Key[A-Z]$/.test(event.code)
        || ["Process", "Unidentified"].includes(event.key) && (!event.code || event.code === "Unidentified"));
      if (!search.disabled && stocks.length && (/^[a-z]$/i.test(event.key) || imeLetter)) {
        startStockTyping(event, composing); return;
      }
      if (!composing && !event.shiftKey && (event.key === "." || event.code === "NumpadDecimal")) {
        event.preventDefault(); if (!event.repeat) openFunctionCommands(); return;
      }
    }
    const physicalKey = /^Key[A-Z]$/.test(event.code) ? event.code.slice(-1).toLowerCase()
      : /^Digit[0-9]$/.test(event.code) ? event.code.slice(-1)
      : /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|Escape)$/.test(event.code) ? event.code
      : event.code === "BracketLeft" ? "[" : event.code === "BracketRight" ? "]" : event.code === "Slash" && !event.shiftKey ? "/" : null;
    // Keep physical navigation/digit keys under Windows IME; letters go to native composition above.
    if (composing && (editable || !physicalKey)) return;
    const rawKey = !editable && physicalKey && (composing || /^Key[A-Z]$/.test(event.code)) ? physicalKey : event.key;
    const key = event.shiftKey && /^Digit[1-8]$/.test(event.code) ? event.code.slice(-1)
      : event.shiftKey && "!@#$%^&*".includes(event.key) && event.key.length === 1 ? String("!@#$%^&*".indexOf(event.key) + 1)
      : rawKey.length === 1 ? rawKey.toLowerCase() : rawKey;
    if (!shortcutHelp.open && shortcutsEnabled.checked && key === "/" && !event.shiftKey && !search.disabled && !editable) {
      event.preventDefault();
      if (!event.repeat) openStockListSearch();
      return;
    }
    if (isChartFullscreen() && fullscreenNavigationOpen && key === "Escape" && !shortcutHelp.open && !globalStockSearch.isOpen) {
      event.preventDefault(); closeStockNavigation(); focusChart(); return;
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
      if (activeView === "quotes") {
        const matches = filteredStocks(), stock = matches.find(stock => stock.key === quoteTable.getSelected()) || matches[0];
        if (stock) { event.preventDefault(); if (!event.repeat) openQuoteStock(stock.key); }
        return;
      }
      const matches = filteredStocks();
      const current = matches.findIndex(stock => stock.key === (activeView === "comparison" ? comparisonStockKey : activeKey));
      const index = Math.max(0, current), stock = matches[index];
      if (stock) {
        event.preventDefault();
        if (!event.repeat) {
          search.blur();
          closeStockNavigation();
          if (current >= 0 && isChartView()) {
            focusChart();
          } else {
            const origin = document.activeElement;
            // Confirm within the existing filtered page.
            Promise.resolve(selectFromKeyboard(stock, index)).then(() => focusChart(origin));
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
        if (!event.repeat) {
          if (activeView === "quotes") quoteTable.step(key === "ArrowUp" ? -1 : 1);
          else stepStock(key === "ArrowUp" ? -1 : 1, { keepNavigationOpen: true });
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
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
    if (activeView === "quotes" && ["[", "]", "Home"].includes(key)) {
      if (!event.shiftKey && !composing && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (key === "Home") quoteTable.latest(); else quoteTable.stepDate(key === "[" ? -1 : 1);
      }
      return;
    }
    if (activeView === "quotes" && !event.shiftKey && !composing && ["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(key)) {
      if (key === "Enter" && target instanceof Element && target.closest("button, a, summary")) return;
      event.preventDefault();
      if (!event.repeat) {
        if (key === "Escape") leaveQuotes();
        else if (key === "Enter") openQuoteStock(quoteTable.getSelected());
        else quoteTable.step(key === "ArrowUp" ? -1 : 1);
      }
      return;
    }
    if (key === "Insert" && !event.shiftKey && !composing && (isChartView() || activeView === "comparison" || activeView === "quotes")) {
      if (event.repeat || addCurrentStockToList()) event.preventDefault();
      return;
    }
    if (cursorCombination) {
      if (isChartView() && app.getAttribute("aria-busy") !== "true" && app.querySelector(".stock-view")?.handleShortcut?.(key, false,
          { cursorCount: event.shiftKey ? 50 : 10, historyEdge: key === "Home" || key === "End" })) event.preventDefault();
      return;
    }
    if (/^[a-z]$/.test(key)) return;
    if (event.shiftKey && !["?", "+"].includes(key) && !(isChartView() && ["ArrowLeft", "ArrowRight", "PageUp", "PageDown", ..."12345678"].includes(key))) return;
    if (event.repeat && (["/", "?", "F1", ..."12345678"].includes(key) ||
        (!event.shiftKey && ["PageUp", "PageDown"].includes(key)) ||
        (activeView === "statistics" && ["[", "]"].includes(key)))) {
      event.preventDefault();
      return;
    }
    if (key === "?" || key === "F1") {
      event.preventDefault();
      researchBasket?.close();
      shortcutHelp.showModal();
    } else if (runViewShortcut(key, event.shiftKey)) event.preventDefault();
  });
  function runViewShortcut(key, shiftKey = false) {
    if (key === "v") {
      const next = activeView === "chart" ? "statistics" : "chart";
      if (document.fullscreenElement) document.exitFullscreen().then(() => showView(next), () => {});
      else showView(next);
    } else if (activeView === "quotes") {
      if (key === "r") quoteTable.refresh();
      else if (key === "[" || key === "]") quoteTable.stepDate(key === "[" ? -1 : 1);
      else if (key === "Home") quoteTable.latest();
      else return false;
    } else if (activeView === "statistics") {
      return (statisticsTab === "indicators" ? indicatorStatistics : statisticsTab === "ma-bull" ? maBullStatistics : marketStatistics).shortcut(key);
    } else if (activeView === "comparison") {
      if (key === "r") stockComparison.refresh();
      else if (["PageUp", "PageDown"].includes(key)) stepStock(key === "PageUp" ? -1 : 1);
      else if (/^[1-8]$/.test(key) && activeKey) changeTimeframe(Object.keys(PERIODS)[Number(key) - 1]);
      else return false;
    } else if (!shiftKey && (key === "PageUp" || key === "PageDown") && stocks.length) {
      stepStock(key === "PageUp" ? -1 : 1);
    } else if (!shiftKey && /^[1-8]$/.test(key) && activeKey) {
      changeTimeframe(Object.keys(PERIODS)[Number(key) - 1]);
    } else if (app.getAttribute("aria-busy") !== "true") {
      if (key === "r" && activeKey) {
        selectStock(activeKey, true);
      } else if (activeView === "trading" && ["j", "k"].includes(key)) {
        return tradingSystem?.stepChartStrategy(key === "j" ? -1 : 1);
      } else if (["m", "i", "c"].includes(key) && activeKey) {
        cycleChartSetting(key, shiftKey ? -1 : 1);
      } else if (key === "b" && activeKey) {
        setSubIndicator(shiftKey ? "volume" : "rangeReturn"); focusChart();
      } else if (key === "d" && activeKey) {
        chartSettingsRoot.querySelector(".record-enabled").click();
      } else if (key === "f" && activeKey) {
        document.getElementById("favorite-current").click();
      } else return app.querySelector(".stock-view")?.handleShortcut?.(key, shiftKey);
    } else return false;
    return true;
  }
  search.addEventListener("input", filterNavigation);
  document.getElementById("retry-search-indices").addEventListener("click", loadIndustryIndices);
  function favoritesChanged() {
    favorites = favoriteStore.current.members; favoritesInitialized = favoriteStore.initialized;
    if (category === "favorites" && [...favorites].some(isSyntheticKey)) applyDefaultIndustryBaseline();
    document.getElementById("favorite-status").textContent = favoriteStore.available ? "" : "浏览器无法保存自选，本次页面仍可使用。";
    renderGroupControls(); filterNavigation(); queuePreferenceSave();
  }
  document.getElementById("favorite-group").addEventListener("change", event => {
    favoriteStore.select(Number(event.target.value)); favoritesChanged(); favoriteManager?.sync();
  });
  favoriteManager = window.KlineFavoriteGroups.createManager({ dialog: document.getElementById("favorite-manager-dialog"), store: favoriteStore,
    getStocks: () => stocks, getIndices: () => [...marketIndices, ...industryIndices, ...conceptIndices, ...customIndices],
    getIndexState: () => ({ status: industryIndicesState, error: industryIndicesError }), loadIndices: loadIndustryIndices,
    onChange: favoritesChanged, onOpen: () => { app.querySelector(".stock-view")?.stopPlayback?.(); } });
  document.getElementById("manage-favorites").addEventListener("click", event => favoriteManager.open(event.currentTarget));
  if (favoritesInitialized) saveFavorites();
  const comparisonRequests = window.KlineRequests.createClient({ base: API_BASE, timeout: 180000, concurrency: 3 });
  const requestComparison = async (path, options = {}) => {
      const body = options.body ? { ...options.body, baselineDate: options.body.baselineDate || industryBaselineDate } : null;
      if (body?.codes) await prepareIndustryIndices(body.codes, { signal: options.signal, refresh: body.refresh, baselineDate: body.baselineDate });
      return comparisonRequests.request(path, body ? { ...options, body } : options);
    };
  const baselineStatsStore = window.createBaselineStatisticsStore({ request: requestComparison });
  stockComparison = window.createStockComparison({ baselineStatsStore, root: document.getElementById("stock-comparison"),
    initialComparisonCurve: comparisonCurve,
    onComparisonCurveChange: value => { comparisonCurve = value; queuePreferenceSave(); },
    initialPlotHeight: comparisonPlotHeight,
    initialComparisonStats: savedComparisonStats,
    onComparisonStatsChange: value => { savedComparisonStats = value; queuePreferenceSave(); },
    onPlotHeightChange: value => { comparisonPlotHeight = value; queuePreferenceSave(); },
    request: requestComparison, initialKey: comparisonStockKey, initialSelectionCleared: comparisonSelectionCleared, initialBaselineDate: comparisonBaselineDate,
    onBaselineChange: value => { comparisonBaselineDate = value; queuePreferenceSave(); if (isChartView()) document.querySelector(".stock-view")?.syncComparisonBaseline?.(); },
    getScope: comparisonScope,
    getContext: () => app.getAttribute("aria-busy") === "true" ? null : app.querySelector(".stock-view")?.getComparisonContext?.(),
    getChartWindow: () => app.querySelector(".stock-view")?.getDateWindow?.(),
    getControls: () => ({ ...app.querySelector(".stock-view")?.getComparisonControls?.(), periods: BASE_PERIODS, period: selectedBasePeriod(), periodLabel: chartPeriodLabel(),
      filtering: comparisonFilter?.pending() || false,
      loading: app.getAttribute("aria-busy") === "true", adjust: adjustment, synthetic: isSyntheticKey(activeKey) || comparisonCandidates().stocks.some(stock => isSyntheticKey(stock.key)),
      markerVisibility: { ...chartMarkers?.getSettings().visibility, statistics: chartStatisticsMarkers?.getSettings().enabled,
        stockEvents: stockEventMarkers?.getSettings().enabled ?? true } }),
    sortRoot: document.getElementById("comparison-sort"),
    onRankingChange: () => { if (activeView !== "comparison") return; renderNavigation(); document.querySelector(".list-caption > span:last-child").textContent = stockComparison.getSortLabel(); },
    onMarkerToggle: group => { if (group === "stockEvents") stockEventMarkers.toggle(); else if (group === "statistics") chartStatisticsMarkers.setEnabled(!chartStatisticsMarkers.getSettings().enabled); else chartMarkers.setVisibility({ [group]: !chartMarkers.getSettings().visibility[group] }); },
    onPeriodChange: changeTimeframe,
    onPresetChange: count => app.querySelector(".stock-view")?.setComparisonPreset?.(count),
    onRefreshReference: async () => {
      const key = app.querySelector(".stock-view")?.stockData.key || activeKey;
      const loaded = await selectStock(key, true, false, true, { keepNavigationOpen: true });
      if (loaded === true) comparisonFilter?.refresh();
      return loaded === true && activeView === "comparison";
    },
    informationRoot: document.getElementById("chart-information"),
    getStockInformation: async (key, context, { signal, refresh }) => {
      const cached = views.get(stockCacheKey(key, context.adjust, context.period, { cycleBasePeriod: context.cycleContext?.basePeriod, cycleBasis: context.cycleContext?.basis }))?.stockData;
      if (cached && !refresh && (context.period !== "cycle" || JSON.stringify(cached.cycleContext) === JSON.stringify(context.cycleContext))) return cached;
      const payload = await requestData(`${instrumentPath(key)}?year=${YEAR}&adjust=${isIndexKey(key) ? "none" : context.adjust}&period=${context.period}${cycleQuery(context.period, context.cycleContext)}${context.period === "day" ? "&historyDays=" + MAX_DAILY_HISTORY : ""}${refresh ? "&refresh=1" : ""}`, { signal });
      return normalizeData({ [key]: payload })[0];
    },
    onChartWindowChange: (start, count) => app.querySelector(".stock-view")?.setDateWindow?.(start, count),
    getMarkers: comparisonMarkers, getMarkerShape: comparisonMarkerShape,
    getFilterRange: () => comparisonFilter?.range() || null,
    onOpenMarkers: () => { selectToolTab("references"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); },
    onOpenInformation: ({ focus = true } = {}) => { selectToolTab("information"); if (narrowLayout) openMobileSidebar("right", focus); else if (!sidebarVisibility.right) toggleSidebar("right"); },
    onOpenNavigation: async () => {
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { return; } }
      if (narrowLayout) openMobileSidebar("left"); else if (!sidebarVisibility.left) toggleSidebar("left");
      search.focus(); search.select();
    },
    onHighlight: key => { comparisonStockKey = key; renderNavigation(); syncBasketCurrentButton(); queuePreferenceSave(); stockEventMarkers?.contextChanged(); },
    onImportBasket: () => {
      const list = researchBasket?.keys() || [];
      let added = 0;
      for (const k of list) if (instrumentForKey(k) && !comparisonAddedStocks.has(k)) { comparisonAddedStocks.add(k); added++; }
      if (added || list.length) { filterNavigation(); queuePreferenceSave(); }
      return added;
    },
    getBasketCount: () => researchBasket?.keys().length || 0,
    onInformationChange: () => { stockEventMarkers?.updateView(); customTimeMarkers?.updateView(); },
    onEventMarker: marker => stockEventMarkers?.open(marker.events[0].id),
    onAdjustWindow: () => showView("chart") });
  document.querySelector("[data-comparison-add]").addEventListener("click", openComparisonPicker);
  comparisonFilter = window.ComparisonFilter.create({ dialog: document.getElementById("comparison-filter-dialog"), chartRoot: document.getElementById("stock-comparison"),
    request: requestComparison, getCandidates: comparisonCandidates,
    getContext: () => ({ reference: activeKey, baselineDate: industryBaselineDate, cycleContext: cycleDescriptor(), period: timeframe, periodLabel: chartPeriodLabel(), adjust: adjustment, today: TODAY }),
    getWindow: () => app.querySelector(".stock-view")?.getDateWindow?.(), initial: savedComparisonFilter,
    onChange: () => {
      if (activeView === "comparison") { stockComparison.setFiltering(comparisonFilter.pending()); stockComparison.markersChanged(); renderNavigation(); }
      queuePreferenceSave();
    }, onSelect: key => stockComparison.highlight(key) });
  comparisonFilter.activate(activeView === "comparison");
  marketStatistics = window.createMarketStatistics({
    root: document.getElementById("market-statistics"), request: requestData,
    getScope: currentListScope,
    openStock: key => selectStock(key),
    onAddBasket: key => { if (instrumentForKey(key)) researchBasket?.toggle(key); },
    isInBasket: key => Boolean(researchBasket?.has(key)),
    escapeHTML, year: YEAR, today: TODAY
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
  maBullStatistics = typeof window.createMaBullStatistics === "function" ? window.createMaBullStatistics({
    root: document.getElementById("ma-bull-statistics"),
    request: requestData,
    getScope: currentListScope,
    getGroups: () => groups,
    getAdjustment: () => adjustment,
    openStock: async (key, options = {}) => {
      if (options.period && Object.hasOwn(PERIODS, options.period)) setTimeframe(options.period);
      await selectStock(key);
      if (options.date) app.querySelector(".stock-view")?.focusTime?.(options.date + " 15:00");
    },
    onSendComparison: keys => {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => instrumentForKey(k));
      for (const k of list) comparisonAddedStocks.add(k);
      showView("comparison"); queuePreferenceSave();
    },
    onAddBasket: keys => {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => instrumentForKey(k));
      if (list.length) researchBasket?.add(list);
    },
    escapeHTML
  }) : null;
  chartMarkers = window.createChartMarkers({ root: document.getElementById("chart-reference-markers"), request: requestData, year: YEAR, esc: escapeHTML,
    getMarkerStyle: kind => kind ? indicators.markerStyleFor(chartSettings, kind) : indicators.sharedMarkerStyle(chartSettings), onMarkerStyle: setMarkerStyle,
    onChange(markers) { referenceMarkers = new Map(markers.map(marker => [marker.date, marker])); app.querySelector(".stock-view")?.syncReferenceMarkers?.(); tradingSystem?.syncReferenceMarkers(); stockComparison?.markersChanged(); } });
  const statisticsMarkerRoot = document.createElement("section"); statisticsMarkerRoot.className = "chart-statistics-marker-settings";
  document.getElementById("chart-reference-markers").append(statisticsMarkerRoot);
  chartStatisticsMarkers = window.createChartStatisticsMarkers({ root: statisticsMarkerRoot, request: requestData,
    getScope: currentListScope,
    getContext: () => ({ active: activeView !== "quotes", period: timeframe, adjustment, settings: chartSettings, cycleContext: cycleDescriptor() }),
    onChange: () => { app.querySelector(".stock-view")?.syncReferenceMarkers?.(); stockComparison?.markersChanged(); },
    onStatus: () => app.querySelector(".stock-view")?.syncStatisticsStatus?.(), onMarkerStyle: setMarkerStyle, escapeHTML });
  const stockEventRoot = document.createElement("section");
  document.getElementById("chart-reference-markers").prepend(stockEventRoot);
  stockEventMarkers = window.createStockEventMarkers({ root: stockEventRoot,
    request: window.KlineRequests.createClient({ base: API_BASE, timeout: 45000, concurrency: 2 }).request,
    getContext: () => {
      const view = app.querySelector(".stock-view"), range = view?.getDateWindow?.();
      if (app.getAttribute("aria-busy") === "true" || !range?.start || ["statistics", "quotes"].includes(activeView)) return null;
      const key = activeView === "comparison" ? stockComparison.getHighlighted() : view.stockData.key;
      const stock = stocks.find(row => row.key === key); if (!stock) return null;
      return { key, name: stock.name, start: String(range.labelStart || range.start).slice(0, 10), end: String(range.end).slice(0, 10), period: timeframe, view: activeView };
    },
    getBars: key => activeView === "comparison" ? stockComparison.getEventBars(key)
      : app.querySelector(".stock-view")?.stockData.key === key ? app.querySelector(".stock-view").stockData.bars : [],
    getStyle: () => indicators.markerStyleFor(chartSettings, "stockEvent"), onStyle: value => setMarkerStyle(value, "stockEvent"),
    onChange: () => { app.querySelector(".stock-view")?.syncReferenceMarkers?.(); stockComparison?.markersChanged(); },
    onOpen: () => { selectToolTab("references"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); },
    onLocate: at => { if (activeView === "comparison") stockComparison.focusTime(at); else app.querySelector(".stock-view")?.focusTime?.(at); } });
  const chartSettingsRoot = document.getElementById("chart-setting-panels");
  const customTimeRoot = document.createElement("section");
  document.getElementById("chart-reference-markers").prepend(customTimeRoot);
  customTimeMarkers = window.KlineCustomTimeMarkers.create({ root: customTimeRoot, esc: escapeHTML,
    getContext: () => {
      const view = app.querySelector(".stock-view"), stock = view?.stockData;
      if (!stock || !stock.bars.length || ["statistics", "quotes"].includes(activeView) || app.getAttribute("aria-busy") === "true") return null;
      const key = activeView === "comparison" ? stockComparison.getHighlighted() : stock.key;
      if (!key) return null;
      return { key, bars: stock.bars, period: stock.meta?.period || "30", periodStarts: stock.periodStarts, cycles: stock.cycles, cycleContext: stock.cycleContext,
        currentAt: view.getCursorTime?.() || stock.bars.at(-1).date + " " + stock.bars.at(-1).time };
    },
    onChange: () => { app.querySelector(".stock-view")?.syncReferenceMarkers?.(); stockComparison?.markersChanged(); },
    onLocate: at => { if (activeView === "comparison") stockComparison.focusTime(at); else app.querySelector(".stock-view")?.focusTime?.(at); } });
  const mainLabels = { none: "纯K线", sma: "MA", ema: "EMA", wma: "WMA", gmma: "顾比均线", regression: "线性回归", boll: "布林带",
    bbi: "BBI", hma: "HMA", dema: "DEMA", tema: "TEMA", donchian: "唐奇安通道", chipCost: "筹码成本", vwma: "VWMA", zigzag: "ZigZag转向线",
    fearGreedAtr: "恐贪 ATR", fearGreedBoll: "恐贪布林", fearGreedPercent: "恐贪百分比" };
  const subLabels = { volume: "成交量", amount: "成交额", macd: "MACD", kdj: "KDJ", rsi: "RSI", rangeReturn: "区间涨幅", changeAmplitude: "涨跌幅及振幅", bodyChange: "实体涨幅", cci: "CCI", wr: "W&R", obv: "OBV", atr: "ATR", bias: "BIAS",
    dmi: "DMI", roc: "ROC", mtm: "MTM", trix: "TRIX", mfi: "MFI", cmf: "CMF", psy: "PSY", industryChange: "行业涨跌占比", industryAmplitude: "行业振幅占比", industryPriceChange: "行业涨跌幅统计", listBaseline: "列表基准涨跌数量", listMacd: "列表MACD多空数量", listChange: "列表涨跌幅统计", listAmplitude: "列表振幅统计", listThreshold: "列表阈值占比" };
  const indicatorOptions = (groups, names) => groups.map(([label, keys]) => `<optgroup label="${label}">${keys.map(key => `<option value="${key}">${escapeHTML(names[key])}</option>`).join("")}</optgroup>`).join("");
  const mainOptions = indicatorOptions([["均线", ["sma", "ema", "wma", "hma", "dema", "tema"]], ["综合趋势", ["gmma", "bbi", "regression", "zigzag"]], ["价格通道", ["boll", "donchian", "fearGreedAtr", "fearGreedBoll", "fearGreedPercent"]], ["筹码与成本", ["chipCost", "vwma"]]], indicators.overlayNames);
  const subOptions = indicatorOptions([["价格动量", ["bodyChange", "rangeReturn", "changeAmplitude", "macd", "kdj", "rsi", "cci", "wr", "bias", "roc", "mtm", "trix", "psy"]], ["当前列表统计", ["listBaseline", "listMacd", "listChange", "listAmplitude", "listThreshold"]], ["行业统计", ["industryChange", "industryAmplitude", "industryPriceChange"]], ["趋势与波动", ["dmi", "atr"]], ["成交量与资金", ["volume", "amount", "obv", "mfi", "cmf"]]], indicators.subNames);
  const colorLabels = indicators.colorLabelsForPeriod(timeframe);
  document.getElementById("chart-indicators").innerHTML = `<section class="panel indicator-preset-section"><div class="section-heading"><h3>主图指标设置</h3><button class="text-button indicator-reset" type="button" title="恢复默认指标、周期、K线配色、日背景和价位线">恢复默认</button></div><div class="chart-settings-body">
    <details class="indicator-price-settings"><summary>价格来源 · 全局默认与单项覆盖</summary><div class="chart-price-source-editor"></div></details>
    <form class="price-level-settings" novalidate aria-label="价位线设置"><fieldset><legend>价位线</legend>
      <label><input type="checkbox" data-price-level-enabled>显示价位线</label>
      <div class="price-level-visibility">${Object.entries(indicators.priceLevelTypes).map(([key, type]) => `<label style="color:${type.color}"><input type="checkbox" data-price-level-visible="${key}">${type.label}</label>`).join("")}</div>
      <div class="price-level-parameters"><label class="price-level-method">支撑／阻力算法<select data-price-level-param="method" aria-describedby="price-level-method-note">${Object.entries(indicators.priceLevelMethods).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label>
        <label>回看根数<input type="number" min="7" max="12000" step="1" required data-price-level-param="lookback"></label><label data-price-level-for="swing volumeSwing">左右确认根数<input type="number" min="1" max="50" step="1" required data-price-level-param="confirmation"></label>
        <label data-price-level-for="volumeSwing" hidden>放量倍数<input type="number" min="1" max="20" step="0.1" required data-price-level-param="volumeMultiplier"></label>
        <label data-price-level-for="volumeProfile" hidden>价格箱数<input type="number" min="4" max="120" step="1" required data-price-level-param="profileBins"></label></div>
      <p class="section-note" id="price-level-method-note" data-price-level-method-note aria-live="polite"></p>
      <button type="submit" class="btn">应用</button><p class="section-note price-level-status" role="status" aria-live="polite"></p>
      <details><summary>计算说明</summary><p class="section-note">算法与参数点击“应用”后一起生效。按当前周期K线计数，包含计算时点，使用完整已加载行情；从收盘价上下选最近价位，相等可选。抄底／逃顶始终为回看区间最低／最高参考价。历史不足或行情无效时留空；成交量算法遇到缺量、无效量或总量为零时仅支撑／阻力留空，不替代为纯价格算法。横线不扩大价格轴，越界数值与缺失原因见“信息”页。突破／跌破配色使用上一根结束时按所选算法算出的参考价。</p></details>
    </fieldset></form>
    <fieldset><legend>主图指标</legend><div class="indicator-options indicator-strip" role="group" aria-label="主图指标">${Object.keys(mainLabels).map(key =>
      `<button class="btn main-indicator-button" type="button" data-main-mode="${key}" aria-pressed="false" title="${escapeHTML(indicators.overlayNames[key] || "纯K线（无叠加）")}">${mainLabels[key]}</button>`).join("")}</div>
      <details class="indicator-more"><summary>主图指标说明</summary><label class="indicator-picker" hidden>全部主图指标<select class="main-indicator-select" aria-label="全部主图指标" aria-describedby="main-indicator-description" aria-keyshortcuts="Alt+M Alt+Shift+M"><option value="none">纯K线（无叠加）</option>${mainOptions}<option value="custom" disabled>多指标叠加</option></select></label>
      <p class="main-indicator-description section-note" id="main-indicator-description" aria-live="polite"></p></details><p class="main-indicator-custom section-note" aria-live="polite" hidden></p></fieldset>
    <form class="zigzag-settings" novalidate aria-label="ZigZag参数设置" hidden><fieldset><legend>ZigZag 参数</legend>
      <div class="indicator-parameters"><label>转向幅度（%）<input type="number" min="0.01" max="99.99" step="0.01" required data-zigzag-deviation aria-label="ZigZag转向幅度百分比"></label>
        <label>转向价格<select data-zigzag-source aria-label="ZigZag价格来源">${["inherit", "original", "close", "open", "high", "low"].map(source => `<option value="${source}">${source === "original" ? "原定义（收盘价）" : indicatorParameters.priceNames[source]}</option>`).join("")}</select></label></div>
      <p class="section-note zigzag-effective"></p><p class="section-note">幅度默认5%，范围0.01%—99.99%，各K线周期可分别保存，百分比不换算。价格来源各周期共用。实线为已确认段，虚线末段可重绘。</p>
      <button class="btn" type="submit">应用当前周期</button><p class="section-note zigzag-status" role="status" aria-live="polite"></p>
    </fieldset></form>
    <fieldset><legend class="sub-pane-editing">正在编辑副图 1</legend><label class="indicator-picker">编辑编号<select class="active-sub-pane" aria-label="正在编辑副图编号">${Array.from({ length: 9 }, (_, index) => `<option value="${index + 1}">副图 ${index + 1}</option>`).join("")}</select></label><div class="sub-pane-switches" role="group" aria-label="副图显隐（Alt+1～9）"></div><div class="indicator-options indicator-strip" role="group" aria-label="副图指标">${Object.entries(subLabels).map(([key, label]) =>
      `<button class="btn sub-indicator-button" type="button" data-sub-mode="${key}" aria-pressed="false" title="${escapeHTML(indicators.subNames[key])}">${label}</button>`).join("")}</div>
      <details class="indicator-more"><summary>副图指标说明</summary><label class="indicator-picker" hidden>全部副图指标<select class="sub-indicator-select" aria-label="全部副图指标" aria-describedby="sub-indicator-description" aria-keyshortcuts="Alt+N Alt+Shift+N">${subOptions}</select></label>
      <p class="sub-indicator-description section-note" id="sub-indicator-description" aria-live="polite"></p></details>
      <div class="body-change-controls" role="group" aria-label="实体涨幅参数" hidden>
        <label class="change-amplitude-periods-field"><span>实体涨幅 N（<span data-body-change-unit></span>）</span><input class="body-change-periods" type="number" min="1" max="12000" step="1" required aria-label="实体涨幅计算周期数N" aria-describedby="body-change-periods-note"></label>
        <p class="section-note" id="body-change-periods-note">最近N根当前周期K线，包含当前柱：（末根收盘价÷首根开盘价−1）×100%。参考涨跌幅以区间首根前收为基准。各副图、各周期独立保存，使用真实行情及当前复权口径。${indicators.bodyChangeComparison.rule}</p>
        <p class="section-note" data-body-change-range></p>
        <p class="section-note body-change-status" role="status"></p>
      </div>
      <div class="change-amplitude-filter" role="group" aria-label="涨跌幅及振幅阈值过滤" hidden>
        <label class="change-amplitude-periods-field"><span>计算周期数N（<span data-change-amplitude-unit></span>）</span><input class="change-amplitude-periods" type="number" min="1" max="12000" step="1" required aria-label="涨跌幅及振幅计算周期数N" aria-describedby="change-amplitude-periods-note"></label>
        <p class="section-note" id="change-amplitude-periods-note">取最近N根当前周期K线，以区间首根原有前收为基准；振幅使用区间最高、最低价。历史不足或所需行情缺失时留空，各副图、各周期独立保存。</p>
        <div class="change-amplitude-inputs">${["change", "amplitude"].map(key => `<label>${key === "change" ? "涨跌幅" : "振幅"}绝对值比较<select data-amplitude-compare="${key}" aria-label="${key === "change" ? "涨跌幅" : "振幅"}绝对值比较"><option value="gt">&gt;</option><option value="ge">≥</option><option value="lt">&lt;</option><option value="le">≤</option></select></label>`).join("")}</div>
        <label><input type="checkbox" data-amplitude-highlight>突出原始振幅小于绝对涨跌幅的柱位</label>
        <details><summary>两条序列独立 Top 排名</summary>${["change", "amplitude"].map(key => `<fieldset data-amplitude-ranking="${key}"><legend>${key === "change" ? "涨跌幅" : "振幅"}</legend><label><input type="checkbox" data-rank-field="enabled">启用Top</label><label>比例 %<input type="number" min="0.001" max="100" step="any" data-rank-field="percent" value="10"></label><label>绝对值排名<select data-rank-field="rank"><option value="max">最大</option><option value="min">最小</option></select></label>${key === "change" ? '<label>分组<select data-rank-field="group"><option value="separate">涨跌分别排名</option><option value="combined">合并绝对值排名（含零值）</option></select></label>' : ""}</fieldset>`).join("")}</details>
        <div class="change-amplitude-inputs"><label>绝对涨跌幅阈值（%）<input type="number" min="0" step="any" required data-change-amplitude-threshold="change" aria-label="绝对涨跌幅阈值百分比"></label>
        <label>振幅阈值（%）<input type="number" min="0" step="any" required data-change-amplitude-threshold="amplitude" aria-label="振幅阈值百分比"></label></div>
        <div class="change-amplitude-inputs"><label>Top筛选方向<select class="change-amplitude-top-mode" aria-label="Top涨跌筛选方向"><option value="off">关闭Top筛选</option><option value="up">仅上涨</option><option value="down">仅下跌</option><option value="both">上涨和下跌</option></select></label>
        <label>Top X（%）<input class="change-amplitude-top-percent" type="number" min="0" max="100" step="any" required aria-label="Top涨跌百分比" aria-describedby="change-amplitude-top-note"></label></div>
        <p class="section-note">按原始值先排名，再与绝对值比较条件取交集；边界并列全部保留，过滤只影响绘制。旧配置沿用≥，原来的Top方向控制保留。</p>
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
    <button class="text-button parameter-edit" type="button" title="编辑当前周期的指标参数（Alt+I）" aria-keyshortcuts="Alt+I">设置指标参数</button>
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
    <div class="list-price-controls" hidden>
      <div class="list-price-fields"><label>比较模式<select class="list-price-mode" aria-label="列表统计比较模式"><option value="relative">相对日期</option><option value="fixed">固定基准</option></select></label>
        <label class="list-price-fixed" hidden>基准日期<input type="date" class="list-price-date" aria-label="列表价格统计基准日期"></label>
        <label>当前指标阈值（%）<input type="number" class="list-price-threshold" min="0" step="any" required aria-label="列表价格统计阈值百分比"></label></div>
      <div class="list-price-relative"><div class="list-price-windows" role="group" aria-label="列表统计交易日窗口"></div>
        <div class="list-price-fields"><label>自定义交易日 N<input type="number" class="list-price-custom" min="1" max="3840" step="1" aria-label="自定义列表统计交易日"></label><button type="button" class="btn" data-list-price-add>加入窗口</button></div></div>
      <button type="button" class="btn" data-list-price-apply>应用统计参数</button>
      <p class="section-note">交易日不随K线周期换算；最多8组，按N升序配色。同窗口涨跌同色，上涨向上、下跌向下，固定基准使用第一色。达到阈值即计入，0%不过滤；未达标股票仍留在有效分母。Enter应用，Esc退出并保留草稿。</p><p class="section-note list-price-status" role="status" aria-live="polite"></p>
    </div>
    <div class="list-threshold-controls" hidden>
      <div class="list-price-fields"><label>统计指标<select class="list-threshold-metric" aria-label="列表阈值占比指标"><option value="change">涨跌幅</option><option value="amplitude">振幅</option></select></label>
        <label>比较模式<select class="list-threshold-mode" aria-label="列表阈值占比比较模式"><option value="relative">相对日期</option><option value="fixed">固定基准</option></select></label>
        <label class="list-threshold-fixed" hidden>基准日期<input type="date" class="list-threshold-date" aria-label="列表阈值占比基准日期"></label></div>
      <div class="list-price-fields"><label>大于（%）<input type="number" class="list-threshold-greater" step="any" required aria-label="列表阈值占比大于百分比"></label>
        <label>小于（%）<input type="number" class="list-threshold-less" step="any" required aria-label="列表阈值占比小于百分比"></label></div>
      <div class="list-threshold-relative"><div class="list-price-windows list-threshold-windows" role="group" aria-label="列表阈值占比交易日窗口"></div>
        <div class="list-price-fields"><label>自定义交易日 N<input type="number" class="list-threshold-custom" min="1" max="3840" step="1" aria-label="自定义列表阈值占比交易日"></label><button type="button" class="btn" data-list-threshold-add>加入窗口</button></div></div>
      <button type="button" class="btn" data-list-threshold-apply>应用统计参数</button>
      <p class="section-note">大于红柱向上，小于绿柱向下，读数均为非负占比。严格比较，相等不命中；两条件独立、允许重叠。涨跌幅按带符号数值比较，振幅阈值须非负，均无100%上限。最多8组，交易日不随K线周期换算。Enter应用，Esc退出并保留草稿。</p>
      <p class="section-note list-threshold-status" role="status" aria-live="polite"></p>
    </div>
    <div class="list-breadth-controls" hidden><div class="list-baseline-controls"><label>基准日期<input type="date" class="list-baseline-date" aria-label="列表统计基准日期"></label><button class="btn" type="button" data-list-baseline-window>取当前窗口首日</button></div><button class="btn" type="button" data-list-breadth-refresh>刷新列表统计</button><p class="section-note list-breadth-scope-note">统计当前列表全部分页的股票，指数不计入。固定基准回看包含未来基准/区间；缺失基准价、行情或因子时不替代。</p><p class="section-note list-baseline-status" role="status"></p></div>
    <div class="indicator-parameter-editor"><h4>主图参数</h4><div class="main-parameter-editor"></div><h4 class="sub-parameter-heading">正在编辑副图 1</h4><div class="sub-parameter-editor"></div></div></div></details>
    <div class="main-indicator-status"><p class="indicator-status section-note" role="status"></p></div>
    <details class="section-note"><summary>指标口径</summary><p>全部主副图周期以日线为基准。分钟线按每日240分钟换算；周线按5个交易日，月线按20个交易日近似换算，四舍五入且至少1根，回归至少2根。换算保持近似观察时长，指标仍按当前周期的实际K线计算。MA/EMA/WMA/HMA/DEMA/TEMA共用周期，VWMA独立设置；顾比、通道及副图参数也可编辑。新高新低范围直接按当前K线周期计算，不参与换算；日量能背景仍按交易日计算，筹码日期及指标系数不变。指标使用全部已加载有效K线，不随缩放或时段显隐重算；历史不足或缺失时留空，暖机后恢复。</p></details>
    </div></section>
    <section class="panel candle-color-section"><div class="section-heading"><h3>配色基准</h3></div><div class="chart-settings-body candle-color-toolbar"><label class="indicator-picker">普通配色方式<select class="candle-color-style" aria-label="普通配色方式"><option value="segments">跨基准分段着色</option><option value="whole">按所选价格整根着色</option></select></label><p class="section-note candle-price-rule"></p><label class="chart-background-setting" title="控制新高新低、天量地量及副图信号背景和标注"><input class="chart-background-enabled" type="checkbox">显示背景色块</label><div class="candle-style-buttons" role="group" aria-label="K线样式"><strong>K线样式</strong>${Object.entries(indicators.candleStyleNames).map(([style, label]) =>
      `<button class="btn candle-style-button" type="button" data-candle-style="${style}" aria-pressed="${chartSettings.candleStyle === style}" title="${escapeHTML(indicators.candleStyleDescriptions[style])}">${label}</button>`).join("")}</div><p class="candle-style-rule section-note" aria-live="polite"></p><select class="candle-color-select" aria-label="K线配色基准" tabindex="-1">${indicators.colorModes.map(mode => `<option value="${mode}">${colorLabels[mode]}</option>`).join("")}</select><div class="candle-color-buttons" role="group" aria-label="K线配色切换">${indicators.colorModes.filter(mode => mode !== "openingTrend").map(mode =>
      `<button class="btn candle-color-button" type="button" data-color-mode="${mode}" data-color-group="${(["aboveMa", "regression", "gapContext", "bodyChangeVsChange", "amplitudeVsChange"].includes(mode) || indicators.priceLevelColorModes[mode]) ? "trend" : mode === "volumePattern" || indicators.stageColorModes[mode] || indicators.extremaColorModes[mode] || indicators.candlePatternModes[mode] ? "stage" : "price"}" aria-pressed="${chartSettings.colorMode === mode}" title="${escapeHTML(indicators.colorNames[mode])}">${colorLabels[mode]}</button>`).join("")}</div><div class="candle-body-change-settings" hidden><label>配色 N（<span data-color-body-change-unit></span>）<input class="candle-body-change-period" type="number" min="1" max="12000" step="1" required aria-label="实体涨跌幅配色N" aria-describedby="candle-body-change-note candle-body-change-status"></label><p id="candle-body-change-note" class="section-note">最近N根当前周期K线，包含当前柱。各周期独立保存，与各副图N独立。实体上涨：大于参考值红色，小于参考值橙色；实体下跌：跌得更多绿色，跌得更少蓝色。相等、实体平盘或比较值缺失灰色。按带符号原值比较，色深按实体涨跌幅绝对值，20%及以上最深。</p><p id="candle-body-change-status" class="candle-body-change-status section-note" role="status" aria-live="polite"></p></div><div class="candle-ma-settings" hidden><label>均线周期（当前K线数）<input class="candle-ma-period" type="number" min="1" max="${indicators.colorMaPeriodMax}" step="1" required aria-label="配色均线周期"></label><p class="candle-ma-status section-note" role="status" aria-live="polite"></p></div><div class="candle-regression-settings" hidden><label>回归线配色规则<select class="candle-regression-basis" aria-label="回归线配色规则">${Object.entries(indicators.regressionColorBasisNames).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label><label>回归周期（当前K线数）<input class="candle-regression-period" type="number" min="2" max="12000" step="1" required aria-label="配色回归周期"></label><p class="section-note">所选价格与收盘价回归线比较；回归线使用最近N根收盘价，与主图回归线及全局价格来源独立。</p><p class="candle-regression-status section-note" role="status" aria-live="polite"></p></div><div class="candle-gap-settings" hidden><label>缺口前后各（当前K线数）<input class="candle-gap-span" type="number" min="1" max="2400" step="1" required aria-label="缺口配色范围" aria-describedby="candle-gap-status"></label><p id="candle-gap-status" class="candle-gap-status section-note" role="status" aria-live="polite"></p></div><div class="candle-extrema-settings" hidden><label>极值配色口径<select class="candle-extrema-comparison" aria-label="极值配色口径"><option value="sameField">同类价格</option><option value="crossField">整根突破</option></select></label></div><div class="candle-price-volume-settings" hidden><label>价量配色价格口径<select class="candle-price-volume-price" aria-label="价量配色价格口径"><option value="highLow">最高／最低价</option><option value="close">收盘价</option></select></label><p class="section-note">价格与量分别沿用新高／新低、天量／地量范围；量能范围单位为当前周期K线数，使用单根量。日量能背景仍按交易日计算。</p></div><strong class="opening-trend-heading">开盘走势 · 可多选</strong><div class="opening-trend-color-buttons" role="group" aria-label="开盘走势 · 可多选">${indicators.openingTrendOrder.map(trend =>
      `<button class="btn candle-color-button" type="button" data-opening-trend="${trend}" aria-pressed="${chartSettings.colorMode === "openingTrend" && chartSettings.openingTrends.includes(trend)}">${indicators.openingTrendNames[trend]}</button>`).join("")}</div><p class="candle-color-rule section-note" aria-live="polite"></p>
    <details class="section-note"><summary>配色说明</summary><p>分钟／日线的前收盘、最低价、最高价、开盘价按前一条有效日线比较；周／月线按上一根对应周／月K线比较。今日／本周／本月开盘价使用本周期开盘：分钟图取当天首根开盘，日、周、月图取当前K线开盘。“今日开盘比昨日开盘”和“今日开盘比昨日收盘”按开盘相对对应基准的涨跌统一着色，高于为红、低于为绿、相等为灰，色深按开盘涨跌幅；分钟图全天K线和量额柱共用结果，周、月及涨跌段使用本周期开盘与可靠的上一周期开盘或收盘比较。首根模式让分钟图当天第一根与昨收比较，后续与首根最高价或最低价比较；日、周、月每周期仅一根，均与前收盘比较。缺少基准或开盘数据时灰色，不用后续K线替代首根。其他模式的实体和影线可在基准处红绿分色，成交量颜色使用收盘相对同一基准，量额柱的空心／实心仍由本根开收决定。开盘走势支持四项多选，按本周期开盘与前收判断高低开，再按当前收盘与本周期开盘判断走高走低：高开高走红、低开低走绿、高开低走橙、低开高走蓝；可同时突出所选类别，未选中、平开、持平或缺数据为灰色；全部取消仍保持开盘走势模式并全部显示灰色。普通配色与开盘走势切换会记住组合。方向键及Home/End只移动焦点，Enter／空格切换选择。分钟图逐根判断，不使用当天未来收盘，所需首根缺失不改用后续开盘，色深按收盘相对本周期开盘的绝对幅度。按幅度配色时，幅度越大颜色越深，20%及以上最深。</p><p>跳空缺口按当前窗口缺口列表，为缺口前后各N根当前周期K线固定着色：前蓝、向上后红、向下后绿，其余灰色。默认前后各10根，可设1—2400；隐藏时段仍计数，范围按窗口裁剪，包含已回补缺口。重叠取最近缺口，同距优先缺口后；缺口色块及背景开关独立。缺口前为历史对照，不生成交易信号。</p></details></div></section>
    <section class="panel gap-settings"><div class="section-heading"><h3>价格缺口</h3><label class="record-toggle"><input class="chart-gap-enabled" type="checkbox">显示</label></div><div class="chart-settings-body"><label class="chart-gap-limit-control">显示数量<select class="chart-gap-limit" aria-label="价格缺口显示数量">${gapLimitOptions}</select></label><p class="section-note">默认最近20个，按当前窗口内发生时间倒序。独立控制缺口色块、边框和编号；列表按所选数量显示。</p></div></section>
    <section class="panel record-settings"><div class="section-heading"><h3>新高新低与量能背景</h3><label class="record-toggle" title="背景开关（Alt+B）"><input class="record-enabled" type="checkbox" aria-keyshortcuts="Alt+B">显示</label></div><div class="chart-settings-body record-settings-body">
      <fieldset><legend>标识类型</legend>${Object.entries(indicators.recordTypes).map(([type, value]) =>
        `<label><input class="record-type" type="checkbox" data-record-type="${type}"><i style="background:${value.color}" aria-hidden="true"></i>${value.label}</label>`).join("")}</fieldset>
      <fieldset class="record-price-ranges"><legend>价格比较范围（<span class="record-price-unit"></span>）</legend>${["high", "low"].map(type =>
        `<div class="record-price-range"><strong>${indicators.recordTypes[type].label}</strong><label>最小<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="min" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最小周期"></label><label>最大<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="max" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最大周期"></label></div>`).join("")}</fieldset>
      <fieldset class="record-price-ranges record-volume-ranges"><legend>量能比较范围（交易日）</legend>${["volumeHigh", "volumeLow"].map(type =>
        `<div class="record-price-range"><strong>${indicators.recordTypes[type].label}</strong><label>最小<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="min" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最小周期"></label><label>最大<input class="record-range" type="number" data-record-range-type="${type}" data-record-range-bound="max" min="1" max="${indicators.recordRangeMax}" step="1" required aria-label="${indicators.recordTypes[type].label}最大周期"></label></div>`).join("")}</fieldset>
      <p class="record-range-status section-note" role="status" aria-live="polite"></p>
      <p class="section-note">实际最长周期 · 周期越长，背景越高、颜色越深</p><details class="section-note"><summary>背景说明</summary><p>四种信号分别设置最小、最大范围，默认3—480，可设置1—${indicators.recordRangeMax}整数。新高用最高价、新低用最低价严格比较此前K线，日线按交易日，分钟线按根数，周线按周，月线按月。天量、地量用完整交易日成交量严格比较此前日量，所有图表均按交易日计数，分钟图须全天时段完整，周/月图取期末交易日信号。不含当前根或当日，相等不算突破。数字显示实际最长周期，低于下限不显示，达到上限则封顶；使用全部已加载历史，残缺数据切断连续历史，仅显示已验证周期。新高贴主图底部、新低贴顶部；天量、地量均贴副图顶部。价格背景高度按各自比较范围从20px线性增加到主图80%，量能背景仍从副图10%线性增加到50%；达到最大周期封顶，最小与最大周期相同则使用各自最大高度；颜色深度仍随实际周期变化，不透明度为2%—30%。缩放和时段显隐不改变计算。</p></details>
    </div></section>`;
  const colorSection = document.querySelector(".candle-color-section");
  const colorBody = colorSection.querySelector(".candle-color-toolbar");
  colorSection.querySelector("h3").textContent = "K线配色";
  const colorBadge = document.createElement("span");
  colorBadge.className = "badge";
  colorBadge.textContent = "Alt+C";
  colorSection.querySelector(".section-heading").append(colorBadge);
  const colorIntro = document.createElement("p");
  colorIntro.className = "section-note";
  colorIntro.textContent = "只设置K线与量额柱的着色规则。选择后立即生效。";
  const colorCurrent = document.createElement("section");
  colorCurrent.className = "color-current";
  colorCurrent.innerHTML = `<div class="color-current-head"><span>当前规则</span><strong class="color-current-name"></strong></div><svg class="color-preview" viewBox="0 0 280 72" aria-hidden="true"></svg><div class="color-preview-chips"></div><p class="color-body-change-readout section-note" hidden></p>`;
  const colorCategories = document.createElement("div");
  colorCategories.className = "color-categories";
  colorCategories.setAttribute("role", "tablist");
  colorCategories.setAttribute("aria-label", "配色分类");
  colorCategories.innerHTML = [["price", "价格基准", "9 种比较"], ["trend", "趋势与区间", "均线 / 回归 / 缺口 / 涨跌幅 / 价位"], ["stage", "阶段与价量", "极值 / 量价 / K线形态 / 剧振"], ["open", "开盘走势", "四项可多选"]]
    .map(([id, label, note]) => `<button class="color-category" type="button" data-color-category="${id}" aria-pressed="false">${label}<small>${note}</small></button>`).join("");
  const colorModeTitle = document.createElement("h3");
  colorModeTitle.className = "color-mode-title";
  colorModeTitle.textContent = "选择比较价格";
  const backgroundRoot = document.getElementById("chart-background-tools");
  const recordSection = document.querySelector(".record-settings");
  const gapSection = document.querySelector(".gap-settings");
  const recordPlaces = { high: "主图底部", low: "主图顶部", volumeHigh: "副图顶部", volumeLow: "副图顶部" };
  for (const input of recordSection.querySelectorAll(".record-type")) {
    const place = document.createElement("small");
    place.className = "record-place";
    place.textContent = recordPlaces[input.dataset.recordType] || "";
    input.parentElement.append(place);
  }
  backgroundRoot.innerHTML = `<section class="panel background-panel"><div class="section-heading"><h3>背景</h3><span class="badge">Alt+B</span></div><div class="chart-settings-body background-body"><p class="section-note">控制图上的信号色块和价格缺口。K线红绿仍在「K线配色」。</p><section class="background-master"><div class="background-switch"><b>显示背景色块</b><div class="segments" role="group" aria-label="显示背景色块"><button type="button" class="btn" data-background-master="on">开</button><button type="button" class="btn" data-background-master="off">关</button></div></div><div class="background-master-input"></div><p class="section-note">与图上的「背景色块」按钮同步。关闭后隐藏新高、新低、天量、地量及副图信号背景，范围仍保留。</p></section></div></section>`;
  backgroundRoot.querySelector(".background-master-input").append(colorBody.querySelector(".chart-background-setting"));
  backgroundRoot.querySelector(".background-body").append(recordSection, gapSection);
  recordSection.querySelector("h3").textContent = "新高、新低与量能";
  for (const node of [...recordSection.querySelector(".record-toggle").childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
  const recordSegments = document.createElement("div");
  recordSegments.className = "segments";
  recordSegments.setAttribute("role", "group");
  recordSegments.setAttribute("aria-label", "这一组背景");
  recordSegments.innerHTML = `<button type="button" class="btn" data-record-group="on">显示</button><button type="button" class="btn" data-record-group="off">隐藏</button>`;
  recordSection.querySelector(".section-heading").append(recordSegments);
  const priceLegend = recordSection.querySelector(".record-price-ranges legend");
  const priceUnit = priceLegend.querySelector(".record-price-unit");
  priceLegend.replaceChildren("价格范围 · ", priceUnit);
  recordSection.querySelector(".record-volume-ranges legend").textContent = "量能范围 · 交易日";
  recordSection.querySelector("fieldset legend").hidden = true;
  for (const node of [...gapSection.querySelector(".record-toggle").childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
  const gapSegments = document.createElement("div");
  gapSegments.className = "segments";
  gapSegments.setAttribute("role", "group");
  gapSegments.setAttribute("aria-label", "显示价格缺口");
  gapSegments.innerHTML = `<button type="button" class="btn" data-gap-group="on">显示</button><button type="button" class="btn" data-gap-group="off">隐藏</button>`;
  gapSection.querySelector(".section-heading").append(gapSegments);
  const gapSelect = gapSection.querySelector(".chart-gap-limit");
  const gapButtons = document.createElement("div");
  gapButtons.className = "segments gap-limit-buttons";
  gapButtons.setAttribute("role", "group");
  gapButtons.setAttribute("aria-label", "价格缺口显示数量");
  gapButtons.innerHTML = indicators.gapLimits.map(limit => `<button type="button" class="btn" data-gap-limit="${limit}">${limit ? "最近" + limit + "个" : "全部"}</button>`).join("");
  gapSelect.classList.add("gap-limit-native");
  gapSelect.before(gapButtons);
  gapSection.querySelector(".section-note").textContent = "缺口色块、边框和编号单独开关，不受背景总开关影响。跳空缺口的K线着色仍在「K线配色」。";
  function syncBackgroundChrome() {
    if (!chartSettingsRoot.querySelector("[data-background-master]")) return;
    for (const button of chartSettingsRoot.querySelectorAll("[data-background-master]")) button.setAttribute("aria-pressed", String((button.dataset.backgroundMaster === "on") === chartSettings.showBackgroundBlocks));
    for (const button of chartSettingsRoot.querySelectorAll("[data-record-group]")) button.setAttribute("aria-pressed", String((button.dataset.recordGroup === "on") === chartSettings.records.enabled));
    for (const button of chartSettingsRoot.querySelectorAll("[data-gap-group]")) button.setAttribute("aria-pressed", String((button.dataset.gapGroup === "on") === chartSettings.showGaps));
    for (const button of chartSettingsRoot.querySelectorAll("[data-gap-limit]")) button.setAttribute("aria-pressed", String(Number(button.dataset.gapLimit) === chartSettings.gapLimit));
    chartSettingsRoot.querySelector(".record-settings").classList.toggle("background-dimmed", !chartSettings.showBackgroundBlocks);
  }
  const colorStyleBlock = document.createElement("div");
  colorStyleBlock.className = "color-style-block";
  const colorStyleTitle = document.createElement("h3");
  colorStyleTitle.className = "color-block-title";
  colorStyleTitle.textContent = "着色方式";
  colorStyleBlock.append(colorStyleTitle, colorBody.querySelector(".candle-color-style").closest("label"), colorBody.querySelector(".candle-price-rule"));
  const colorPointer = document.createElement("p");
  colorPointer.className = "section-note";
  colorPointer.textContent = "背景色块、缺口显示和新高、新低、天量、地量范围仍在「背景」页。";
  colorCurrent.append(colorBody.querySelector(".candle-color-rule"));
  const patternSettings = document.createElement("div");
  patternSettings.className = "candle-volume-pattern-settings";
  patternSettings.hidden = true;
  const patternFields = [
    ["positionPeriod", "位置周期（含本根）", 2, 12000, 1], ["volumePeriod", "此前均量周期（不含本根）", 1, 12000, 1],
    ["lowThreshold", "低位上限（%）", 0, 100], ["highThreshold", "高位下限（%）", 0, 100],
    ["expansionRatio", "放量倍数（大于1）", 1], ["contractionRatio", "缩量倍数（0—1之间）", 0, 1],
    ["shadowBodyRatio", "影线／实体最小倍数", 0], ["shadowRangePct", "影线最小占比（%）", 0, 100],
    ["stallDownPct", "滞跌最大跌幅（%）", 0, 100], ["stallUpPct", "滞涨最大涨幅（%）", 0, 100]
  ];
  patternSettings.innerHTML = `<div class="volume-pattern-actions"><strong>量价形态 · 可多选</strong><button class="btn" type="button" data-volume-pattern-action="all">全选</button><button class="btn" type="button" data-volume-pattern-action="clear">清空</button></div>
    <div class="volume-pattern-options">${["low", "high"].map(position => `<fieldset><legend>${position === "low" ? "低位" : "高位"}</legend>${Object.entries(indicators.volumePatterns).filter(([, spec]) => spec.position === position).map(([key, spec]) => `<label><input type="checkbox" data-volume-pattern="${key}"><span><i style="background:${spec.color}"></i>${spec.label}</span></label>`).join("")}</fieldset>`).join("")}</div>
    <div class="volume-pattern-parameters">${patternFields.map(([key, label, min, max, step]) => `<label>${label}<input type="number" data-volume-pattern-param="${key}" min="${min}" ${max === undefined ? "" : `max="${max}"`} step="${step || "any"}" required aria-label="量价形态${label}" aria-describedby="volume-pattern-status"></label>`).join("")}</div>
    <button class="btn volume-pattern-apply" type="button">应用参数</button><p id="volume-pattern-status" class="volume-pattern-status section-note" role="status" aria-live="polite"></p>
    <p class="section-note">周期均按当前K线根数，各周期共用参数。位置＝（收盘−区间最低）÷（区间最高−最低）；量比＝本根量÷此前均量。长影线须同时达到实体倍数、振幅占比且严格长于另一侧；滞跌为[-跌幅, 0%]，滞涨为[0%, 涨幅]。重叠按长影线 → 滞涨滞跌 → 上涨下跌显色。参数点击应用或按Enter整体生效。</p>`;
  const amplitudeSettings = document.createElement("div");
  amplitudeSettings.className = "candle-amplitude-change-settings";
  amplitudeSettings.hidden = true;
  const amplitudeFields = [
    ["lookback", "比较N（当前周期K线数，含本根）", 1, 12000, 1], ["positionPeriod", "位置L（含本根）", 2, 12000, 1],
    ["lowThreshold", "低位上限（%）", 0, 100, "any"], ["highThreshold", "高位下限（%）", 0, 100, "any"]
  ];
  amplitudeSettings.innerHTML = `<fieldset class="amplitude-change-options"><legend>振幅 > 绝对涨跌幅 · 可多选</legend>
    <label><input type="checkbox" data-amplitude-change="low">低位（固定红色）</label><label><input type="checkbox" data-amplitude-change="high">高位（固定绿色）</label></fieldset>
    <div class="amplitude-change-parameters">${amplitudeFields.map(([key, label, min, max, step]) => `<label>${label}<input type="number" data-amplitude-change-param="${key}" min="${min}" max="${max}" step="${step}" required aria-label="振幅大于涨幅${label}" aria-describedby="amplitude-change-status"></label>`).join("")}</div>
    <button class="btn amplitude-change-apply" type="button">应用参数</button><p id="amplitude-change-status" class="amplitude-change-status section-note" role="status" aria-live="polite"></p>
    <p class="section-note">N默认1，各周期独立保存，与副图N独立。位置参数独立于量价形态。位置＝（收盘−最近L根最低）÷（最近L根最高−最低）×100%，低位≤上限、高位≥下限。勾选立即生效；数值点击应用或按Enter整体生效。中间位置、未命中、未勾选或数据不足灰显。</p>`;
  const engulfingSettings = document.createElement("div");
  engulfingSettings.className = "candle-engulfing-settings";
  engulfingSettings.hidden = true;
  engulfingSettings.innerHTML = `<label>包覆口径<select class="candle-engulfing-comparison" aria-label="包覆口径"><option value="body">实体</option><option value="range">整根</option></select></label><p class="section-note">两种包覆共用口径，切换立即生效。实体比较开收范围，整根比较最高最低；允许一端相等，至少一端严格超出。前后须为相反阴阳线，平盘不命中，仅突出后根。</p>`;
  const shockSettings = document.createElement("div");
  shockSettings.className = "candle-stage-shock-settings";
  shockSettings.hidden = true;
  let renderedShockSettings = null;
  shockSettings.innerHTML = `<div class="stage-shock-parameters">${[
    ["lookback", "回看N（含本根）", 'min="1" max="12000" step="1"'],
    ["threshold", "振幅阈值（%）", 'min="0" step="any"'],
    ["followBars", "后续M（当前周期K线数）", 'min="1" max="12000" step="1"']
  ].map(([key, label, bounds]) => `<label>${label}<input type="number" data-stage-shock-param="${key}" ${bounds} required aria-label="阶段剧振${label}" aria-describedby="stage-shock-status"></label>`).join("")}</div>
    <button class="btn stage-shock-apply" type="button">应用参数</button><p id="stage-shock-status" class="stage-shock-status section-note" role="status" aria-live="polite"></p>
    <p class="section-note">振幅＝（最近N根最高−最低）÷区间首根前收×100%。达到阈值后突出其后第1至M根，连续触发延长、重叠合并；触发柱可属于先前触发的观察范围。阳线红、阴线绿、平盘灰。各周期共用参数，N/M按当前周期K线数计数；隐藏时段仍计数，行情中断清除范围。点击应用或按Enter整体生效。</p>`;
  const candleStructureSettings = document.createElement("div");
  candleStructureSettings.className = "candle-structure-settings";
  candleStructureSettings.hidden = true;
  let renderedCandlePatternSettings = null;
  const candleStructureFields = [
    ["longBodyPct", "长实体 / 自身振幅（%）", "孕线首根、刺透／乌云、星形首末、三兵／乌鸦及三法首末", 0, 100],
    ["smallBodyPct", "小实体 / 首根实体（%）", "孕线后根、星形中间及三法中间三根；允许平盘或一字线作为中间小实体", 0, 100],
    ["dojiBodyPct", "十字实体 / 自身振幅（%）", "十字星、蜻蜓及墓碑；须小于长实体比例", 0, 100],
    ["shortShadowPct", "短影 / 自身振幅（%）", "蜻蜓上影及墓碑下影；小于50%", 0, 50],
    ["longShadowPct", "长影 / 自身振幅（%）", "蜻蜓下影及墓碑上影；大于50%", 50, 100],
    ["closeExtremePct", "收盘距极值 / 自身振幅（%）", "红三兵距最高、三只乌鸦距最低；不超过50%", 0, 50]
  ];
  candleStructureSettings.innerHTML = `<strong>K线结构形态 · 共享参数</strong><div class="candle-structure-parameters">${candleStructureFields.map(([key, label, note, min, max]) =>
    `<label>${label}<input type="number" data-candle-pattern-param="${key}" min="${min}" max="${max}" step="any" required aria-label="K线形态${label}" aria-describedby="candle-structure-note-${key} candle-structure-status"><small id="candle-structure-note-${key}">${note}</small></label>`).join("")}</div>
    <button class="btn candle-structure-apply" type="button">应用参数</button><p id="candle-structure-status" class="candle-structure-status section-note" role="status" aria-live="polite"></p>
    <p class="section-note">全部13种结构形态、各周期共用。长实体>0且≤100%，小实体>0且<100%，十字实体≥0且小于长实体。只突出完成的最后一根，不要求前期趋势或跳空。点击应用或按Enter整体生效，切换模式／周期保留未应用草稿。</p>`;
  colorBody.querySelector(".candle-color-buttons").after(engulfingSettings, shockSettings, candleStructureSettings, amplitudeSettings, patternSettings);
  colorBody.prepend(colorIntro, colorCurrent, colorCategories, colorModeTitle);
  colorBody.querySelector(".opening-trend-color-buttons").after(colorStyleBlock, colorBody.querySelector(".candle-style-buttons"), colorBody.querySelector(".candle-style-rule"));
  colorBody.append(colorPointer);
  document.getElementById("candle-color-tools").append(colorSection);
  let colorCategory = "price", shownColorMode = null;
  function colorCategoryForMode(mode) {
    if (mode === "openingTrend" || indicators.openingTrendModes[mode]) return "open";
    if (["aboveMa", "regression", "gapContext", "bodyChangeVsChange", "amplitudeVsChange"].includes(mode) || indicators.priceLevelColorModes[mode]) return "trend";
    if (mode === "volumePattern" || indicators.stageColorModes[mode] || indicators.extremaColorModes[mode] || indicators.candlePatternModes[mode]) return "stage";
    return "price";
  }
  function renderColorChrome() {
    if (chartSettings.colorMode !== shownColorMode) {
      colorCategory = colorCategoryForMode(chartSettings.colorMode);
      shownColorMode = chartSettings.colorMode;
    }
    const labels = indicators.colorLabelsForPeriod(timeframe);
    const openingNames = chartSettings.openingTrends.map(trend => indicators.openingTrendNames[trend]);
    chartSettingsRoot.querySelector(".color-current-name").textContent = chartSettings.colorMode === "openingTrend"
      ? openingNames.join("、") || "开盘走势" : labels[chartSettings.colorMode];
    const titles = { price: "选择比较价格", trend: "选择规则", stage: "选择要突出的K线", open: "开盘走势 · 可多选" };
    colorModeTitle.hidden = colorCategory === "open";
    colorModeTitle.textContent = titles[colorCategory];
    for (const button of chartSettingsRoot.querySelectorAll("[data-color-category]")) button.setAttribute("aria-pressed", String(button.dataset.colorCategory === colorCategory));
    for (const button of chartSettingsRoot.querySelectorAll("[data-color-mode]")) button.hidden = button.dataset.colorGroup !== colorCategory;
    const opening = colorCategory === "open";
    chartSettingsRoot.querySelector(".opening-trend-heading").hidden = !opening;
    chartSettingsRoot.querySelector(".opening-trend-color-buttons").hidden = !opening;
    colorStyleBlock.hidden = colorCategory !== "price";
    const bodyChangeColor = chartSettings.colorMode === "bodyChangeVsChange";
    chartSettingsRoot.querySelector(".color-body-change-readout").hidden = !bodyChangeColor;
    const volumePatternColor = chartSettings.colorMode === "volumePattern";
    const amplitudeChangeColor = chartSettings.colorMode === "amplitudeVsChange";
    const candlePatternColor = Boolean(indicators.candlePatternModes[chartSettings.colorMode]);
    const priceLevelColor = indicators.priceLevelColorModes[chartSettings.colorMode];
    const chips = candlePatternColor ? candlePatternChips() : priceLevelColor ? [[priceLevelColor.color, "命中（固定" + (priceLevelColor.direction === "down" ? "绿" : "红") + "色）"], ["#91a1b8", "未命中／相等／缺数据"]]
      : amplitudeChangeColor ? amplitudeChangeChips() : volumePatternColor ? volumePatternChips() : bodyChangeColor
      ? [...Object.entries(BODY_CHANGE_COLOR_LABELS).map(([key, label]) => [BODY_CHANGE_COLORS[key][2], label]), ["#91a1b8", "相等／实体平盘／缺失"]]
      : chartSettings.colorMode === "gapContext"
      ? [["#548de0", "缺口前"], ["#f16b73", "向上之后"], ["#45c791", "向下之后"], ["#7d8da3", "其余"]]
      : chartSettings.colorMode === "openingTrend"
        ? [["#f16b73", "高开高走"], ["#45c791", "低开低走"], ["#efad46", "高开低走"], ["#548de0", "低开高走"], ["#7d8da3", "未选中"]]
        : [["#f16b73", "高于基准"], ["#45c791", "低于基准"], ["#7d8da3", "无有效基准"]];
    chartSettingsRoot.querySelector(".color-preview-chips").innerHTML = chips.map(([color, label]) => `<span><i style="background:${color}"></i>${label}</span>`).join("");
    const preview = chartSettingsRoot.querySelector(".color-preview");
    if (candlePatternColor) {
      const structure = indicators.structuralCandleModes[chartSettings.colorMode];
      const examples = {
        bullishHarami: [[110, 111, 99, 100], [100, 106, 99, 105]],
        piercingLine: [[110, 111, 99, 100], [102, 109, 101, 108]],
        morningStar: [[110, 111, 99, 100], [101, 104, 100, 103], [102, 110, 101, 109]],
        threeWhiteSoldiers: [[100, 111, 99, 110], [108, 119, 107, 118], [116, 127, 115, 126]],
        risingThreeMethods: [[100, 111, 99, 110], [108, 110, 104, 106], [106, 108, 103, 107], [107, 109, 101, 107], [107, 115, 106, 114]],
        doji: [[105, 110, 100, 105], [109, 110, 100, 109], [101, 110, 100, 101]],
        dragonflyDoji: [[109, 110, 100, 109]], gravestoneDoji: [[101, 110, 100, 101]]
      };
      const opposite = { bearishHarami: "bullishHarami", darkCloudCover: "piercingLine", eveningStar: "morningStar",
        threeBlackCrows: "threeWhiteSoldiers", fallingThreeMethods: "risingThreeMethods" };
      let rows = structure ? examples[opposite[chartSettings.colorMode] || chartSettings.colorMode] : [
        [110, 115, 95, 100], [99, 116, 94, 111], [112, 117, 93, 98], [99, 102, 96, 100],
        [101, 104, 98, 101], [102, 105, 96, 99], [98, 106, 95, 103]];
      if (opposite[chartSettings.colorMode]) rows = rows.map(([o, h, l, c]) => [220 - o, 220 - l, 220 - h, 220 - c]);
      rows = rows.slice();
      while (rows.length < 7) rows.push([104, 108, 99, 106]);
      const samples = rows.map(([o, h, l, c], i) =>
        ({ date: "2000-01-0" + (i + 1), time: "15:00", o, h, l, c, previousClose: 100 }));
      const references = chartSettings.colorMode === "stageShock"
        ? indicators.stageShockReferences(samples, chartSettings.stageShockColor, { period: "day" })
        : structure ? indicators.candlePatternReferences(samples, chartSettings.colorMode, chartSettings.candlePatternColor, { period: "day" })
        : indicators.engulfingReferences(samples, chartSettings.colorMode, chartSettings.engulfingComparison, { period: "day" });
      const low = Math.min(...samples.map(b => b.l)), high = Math.max(...samples.map(b => b.h));
      const y = price => 64 - (price - low) / (high - low) * 56;
      preview.innerHTML = samples.map((bar, index) => {
        const color = references[index].color, x = 16 + index * 38, direction = bar.c > bar.o ? "up" : bar.c < bar.o ? "down" : "flat";
        const hollow = direction !== "flat" && (chartSettings.candleStyle === "hollow" || chartSettings.candleStyle === "upHollow" && direction === "up");
        return `<line x1="${x + 7}" y1="${y(bar.h)}" x2="${x + 7}" y2="${y(bar.l)}" stroke="${color}"/><rect x="${x}" y="${Math.min(y(bar.o), y(bar.c))}" width="14" height="${Math.max(Math.abs(y(bar.c) - y(bar.o)), 2)}" fill="${hollow ? "none" : color}" stroke="${color}" data-direction="${direction}" data-o="${bar.o}" data-h="${bar.h}" data-l="${bar.l}" data-c="${bar.c}"/>`;
      }).join("");
      return;
    }
    const patternPreviewColors = volumePatternColor || amplitudeChangeColor ? [...new Set(chips.map(([color]) => color))] : [];
    const guide = 36;
    let marks = bodyChangeColor || volumePatternColor || amplitudeChangeColor ? "" : `<line x1="8" y1="${guide}" x2="272" y2="${chartSettings.colorMode === "regression" ? 26 : guide}" stroke="#ffd000" stroke-dasharray="${chartSettings.colorMode === "regression" || chartSettings.colorMode === "aboveMa" ? "0" : "4 3"}"/>`;
    (priceLevelColor ? [28, 44, 36, 22, 48, 32, 40] : bodyChangeColor ? [22, 18, 44, 52, 36, 12, 54] : [28, 22, 40, 18, 34, 16, 30]).forEach((offset, index) => {
      const up = offset < guide;
      const bodyChange = [3, 5, -3, -5, 0, 20, -20][index], change = [1, 8, -1, -8, 0, 10, -10][index];
      const color = priceLevelColor ? ((priceLevelColor.direction === "down" ? offset > guide : offset < guide) ? priceLevelColor.color : "#91a1b8")
        : volumePatternColor || amplitudeChangeColor ? patternPreviewColors[index % patternPreviewColors.length] : bodyChangeColor ? colorReferenceColor(null, { kind: "bodyChangeVsChange", bodyChangePct: bodyChange,
        changePct: change, comparison: indicators.compareBodyChange(bodyChange, change) })
        : chartSettings.colorMode === "gapContext" ? ["#7d8da3", "#548de0", "#f16b73", "#7d8da3", "#548de0", "#45c791", "#7d8da3"][index]
        : up ? "#f16b73" : "#45c791";
      const x = 16 + index * 38;
      marks += `<line x1="${x + 7}" y1="${offset - 10}" x2="${x + 7}" y2="${offset + 16}" stroke="${color}"/><rect x="${x}" y="${Math.min(offset, guide)}" width="14" height="${Math.max(Math.abs(guide - offset), 2)}" fill="${up ? "none" : color}" stroke="${color}"/>`;
    });
    preview.innerHTML = marks;
  }
  const subSettingsRoot = document.getElementById("sub-indicator-tools");
  subSettingsRoot.innerHTML = `<section class="panel sub-indicator-section"><div class="section-heading"><h3>副图指标配置</h3></div><div class="chart-settings-body">
    <button class="text-button sub-settings-parameter-edit" type="button" title="编辑当前副图参数（Alt+S）" aria-keyshortcuts="Alt+S">设置副图参数</button>
    <div class="sub-indicator-parameters"></div><div class="sub-indicator-status"></div></div></section>`;
  subSettingsRoot.querySelector(".chart-settings-body").prepend(chartSettingsRoot.querySelector(".sub-pane-editing").closest("fieldset"));
  for (const selector of [".sub-parameter-heading", ".list-price-controls", ".list-threshold-controls", ".list-breadth-controls", ".sub-parameter-editor"]) {
    subSettingsRoot.querySelector(".sub-indicator-parameters").append(chartSettingsRoot.querySelector(selector));
  }
  const listPriceDrafts = new Map();
  function listPriceDraft() {
    if (!listPriceDrafts.has(chartSettings.activeSubPane)) listPriceDrafts.set(chartSettings.activeSubPane,
      { ...chartSettings.listPriceStats, windows: [...chartSettings.listPriceStats.windows], baselineDate: chartSettings.listBaselineDate });
    const draft = listPriceDrafts.get(chartSettings.activeSubPane);
    if (!draft.baselineDate && chartSettings.listBaselineDate) draft.baselineDate = chartSettings.listBaselineDate;
    return draft;
  }
  function renderListPriceSettings(reset = false) {
    const root = chartSettingsRoot.querySelector(".list-price-controls");
    root.hidden = !isPriceStatsPane(chartSettings.subIndicator);
    if (reset) listPriceDrafts.clear();
    if (root.hidden) return;
    const draft = listPriceDraft();
    const scope = chartSettings.subIndicator === "industryPriceChange" ? "行业" : "列表";
    for (const [selector, label] of [[".list-price-mode", scope + "统计比较模式"], [".list-price-date", scope + "价格统计基准日期"],
      [".list-price-threshold", scope + "价格统计阈值百分比"], [".list-price-windows", scope + "统计交易日窗口"], [".list-price-custom", "自定义" + scope + "统计交易日"]]) root.querySelector(selector).setAttribute("aria-label", label);
    root.querySelector(".list-price-mode").value = draft.comparisonMode;
    const date = root.querySelector(".list-price-date");
    date.max = closedBaselineLimit(); date.value = draft.baselineDate || "";
    root.querySelector(".list-price-threshold").value = draft[isChangeStatsPane(chartSettings.subIndicator) ? "changeThreshold" : "amplitudeThreshold"];
    root.querySelector(".list-price-fixed").hidden = draft.comparisonMode !== "fixed";
    root.querySelector(".list-price-relative").hidden = draft.comparisonMode !== "relative";
    const windows = [...new Set([1, 3, 6, 10, 20, 30, 60, 120, 240, ...draft.windows])].sort((a, b) => a - b);
    root.querySelector(".list-price-windows").innerHTML = windows.map(n => `<label><input type="checkbox" value="${n}" data-list-price-window ${draft.windows.includes(n) ? "checked" : ""}>${n}日</label>`).join("");
  }
  function captureListPriceDraft() {
    const root = chartSettingsRoot.querySelector(".list-price-controls"), draft = listPriceDraft();
    draft.comparisonMode = root.querySelector(".list-price-mode").value;
    draft.baselineDate = root.querySelector(".list-price-date").value || null;
    draft[isChangeStatsPane(chartSettings.subIndicator) ? "changeThreshold" : "amplitudeThreshold"] = root.querySelector(".list-price-threshold").valueAsNumber;
    draft.windows = [...root.querySelectorAll("[data-list-price-window]:checked")].map(input => Number(input.value));
    return draft;
  }
  function applyListPriceDraft() {
    const status = chartSettingsRoot.querySelector(".list-price-status");
    try {
      const draft = captureListPriceDraft(), listPriceStats = indicators.normalizeListPriceStats(draft);
      let date = listPriceStats.comparisonMode === "fixed" ? draft.baselineDate : chartSettings.listBaselineDate;
      if (listPriceStats.comparisonMode === "fixed" && !date && !chartSettings.listBaselineDate) {
        const range = app.querySelector(".stock-view")?.getDateWindow?.();
        date = (range?.labelStart || range?.start || "").slice(0, 10);
      }
      if (listPriceStats.comparisonMode === "fixed" && (!date || date > closedBaselineLimit())) throw new Error("请选择已收盘的有效基准日期，不能晚于当前北京时间。");
      if (applyChartSettings(indicators.updateSubPane(chartSettings, chartSettings.activeSubPane, { listPriceStats, listBaselineDate: date || null }), false, chartSettings.subIndicator === "industryPriceChange" ? "行业统计参数已保存" : "列表统计参数已保存")) {
        draft.baselineDate = date || null;
        renderListPriceSettings(); status.textContent = "统计参数已应用";
      }
    } catch (error) { status.textContent = error.message; }
  }
  const listPriceControls = chartSettingsRoot.querySelector(".list-price-controls");
  listPriceControls.addEventListener("input", captureListPriceDraft);
  listPriceControls.addEventListener("change", event => {
    const draft = captureListPriceDraft();
    listPriceControls.querySelector(".list-price-fixed").hidden = draft.comparisonMode !== "fixed";
    listPriceControls.querySelector(".list-price-relative").hidden = draft.comparisonMode !== "relative";
    if (event.target.matches("[data-list-price-window]")) listPriceControls.querySelector(".list-price-status").textContent = draft.windows.length > 8 ? "最多同时选择8个窗口。" : "参数草稿，按Enter或点击应用。";
  });
  listPriceControls.querySelector("[data-list-price-apply]").addEventListener("click", applyListPriceDraft);
  listPriceControls.querySelector("[data-list-price-add]").addEventListener("click", () => {
    const input = listPriceControls.querySelector(".list-price-custom"), n = input.valueAsNumber, draft = captureListPriceDraft();
    if (!Number.isInteger(n) || n < 1 || n > 3840 || !draft.windows.includes(n) && draft.windows.length >= 8) {
      listPriceControls.querySelector(".list-price-status").textContent = "自定义N须为1—3840整数，最多同时选择8个不同窗口。"; return;
    }
    draft.windows = [...new Set([...draft.windows, n])].sort((a, b) => a - b); renderListPriceSettings();
  });
  listPriceControls.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); applyListPriceDraft(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); captureListPriceDraft(); if (mobileSidebar) closeMobileSidebar(false); focusChart(); }
  });
  const listThresholdDrafts = new Map(), listThresholdControls = chartSettingsRoot.querySelector(".list-threshold-controls");
  function listThresholdDraft() {
    if (!listThresholdDrafts.has(chartSettings.activeSubPane)) listThresholdDrafts.set(chartSettings.activeSubPane,
      { ...indicators.normalizeListThresholdStats(chartSettings.listThresholdStats), baselineDate: chartSettings.listBaselineDate });
    const draft = listThresholdDrafts.get(chartSettings.activeSubPane);
    if (!draft.baselineDate && chartSettings.listBaselineDate) draft.baselineDate = chartSettings.listBaselineDate;
    return draft;
  }
  function renderListThresholdSettings(reset = false) {
    listThresholdControls.hidden = chartSettings.subIndicator !== "listThreshold";
    if (reset) listThresholdDrafts.clear();
    if (listThresholdControls.hidden) return;
    const draft = listThresholdDraft();
    listThresholdControls.querySelector(".list-threshold-metric").value = draft.metric;
    listThresholdControls.querySelector(".list-threshold-mode").value = draft.comparisonMode;
    const date = listThresholdControls.querySelector(".list-threshold-date");
    date.max = closedBaselineLimit(); date.value = draft.baselineDate || "";
    for (const key of ["greater", "less"]) {
      const input = listThresholdControls.querySelector(".list-threshold-" + key);
      input.value = Number.isFinite(draft[draft.metric][key]) ? draft[draft.metric][key] : "";
      if (draft.metric === "amplitude") input.min = "0"; else input.removeAttribute("min");
    }
    listThresholdControls.querySelector(".list-threshold-fixed").hidden = draft.comparisonMode !== "fixed";
    listThresholdControls.querySelector(".list-threshold-relative").hidden = draft.comparisonMode !== "relative";
    const windows = [...new Set([1, 3, 6, 10, 20, 30, 60, 120, 240, ...draft.windows])].sort((a, b) => a - b);
    listThresholdControls.querySelector(".list-threshold-windows").innerHTML = windows.map(n => `<label><input type="checkbox" value="${n}" data-list-threshold-window ${draft.windows.includes(n) ? "checked" : ""}>${n}日</label>`).join("");
  }
  function captureListThresholdDraft() {
    const draft = listThresholdDraft();
    draft.comparisonMode = listThresholdControls.querySelector(".list-threshold-mode").value;
    draft.baselineDate = listThresholdControls.querySelector(".list-threshold-date").value || null;
    for (const key of ["greater", "less"]) draft[draft.metric][key] = listThresholdControls.querySelector(".list-threshold-" + key).valueAsNumber;
    draft.windows = [...listThresholdControls.querySelectorAll("[data-list-threshold-window]:checked")].map(input => Number(input.value));
    return draft;
  }
  function applyListThresholdDraft() {
    const status = listThresholdControls.querySelector(".list-threshold-status");
    try {
      const draft = captureListThresholdDraft(), listThresholdStats = indicators.normalizeListThresholdStats(draft);
      let date = draft.comparisonMode === "fixed" ? draft.baselineDate : chartSettings.listBaselineDate;
      if (draft.comparisonMode === "fixed" && !date && !chartSettings.listBaselineDate) {
        const range = app.querySelector(".stock-view")?.getDateWindow?.();
        date = (range?.labelStart || range?.start || "").slice(0, 10);
      }
      if (draft.comparisonMode === "fixed" && (!date || date > closedBaselineLimit())) throw new Error("请选择已收盘的有效基准日期，不能晚于当前北京时间。");
      if (applyChartSettings(indicators.updateSubPane(chartSettings, chartSettings.activeSubPane, { listThresholdStats, listBaselineDate: date || null }), false, "列表阈值占比参数已保存")) {
        draft.baselineDate = date || null; renderListThresholdSettings(); status.textContent = "统计参数已应用";
      }
    } catch (error) { status.textContent = error.message; }
  }
  listThresholdControls.addEventListener("input", captureListThresholdDraft);
  listThresholdControls.addEventListener("change", event => {
    const draft = captureListThresholdDraft();
    if (event.target.matches(".list-threshold-metric")) { draft.metric = event.target.value; renderListThresholdSettings(); }
    listThresholdControls.querySelector(".list-threshold-fixed").hidden = draft.comparisonMode !== "fixed";
    listThresholdControls.querySelector(".list-threshold-relative").hidden = draft.comparisonMode !== "relative";
    listThresholdControls.querySelector(".list-threshold-status").textContent = draft.windows.length > 8 ? "最多同时选择8个窗口。" : "参数草稿，按Enter或点击应用。";
  });
  listThresholdControls.querySelector("[data-list-threshold-apply]").addEventListener("click", applyListThresholdDraft);
  listThresholdControls.querySelector("[data-list-threshold-add]").addEventListener("click", () => {
    const n = listThresholdControls.querySelector(".list-threshold-custom").valueAsNumber, draft = captureListThresholdDraft();
    if (!Number.isInteger(n) || n < 1 || n > 3840 || !draft.windows.includes(n) && draft.windows.length >= 8) {
      listThresholdControls.querySelector(".list-threshold-status").textContent = "自定义N须为1—3840整数，最多同时选择8个不同窗口。"; return;
    }
    draft.windows = [...new Set([...draft.windows, n])].sort((a, b) => a - b); renderListThresholdSettings();
  });
  listThresholdControls.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); applyListThresholdDraft(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); captureListThresholdDraft(); if (mobileSidebar) closeMobileSidebar(false); focusChart(); }
  });
  let settingsMainSelection = null, settingsSubSelection = null, settingsEditedPane = null, settingsPeriod = null;
  function renderPriceLevelMethod() {
    const method = chartSettingsRoot.querySelector('[data-price-level-param="method"]').value;
    for (const label of chartSettingsRoot.querySelectorAll("[data-price-level-for]")) {
      label.hidden = !label.dataset.priceLevelFor.split(" ").includes(method);
      label.querySelector("input").disabled = label.hidden;
    }
    chartSettingsRoot.querySelector("[data-price-level-method-note]").textContent = indicators.priceLevelMethodNotes[method] || "";
  }
  function renderChartSettings(syncParameters = true) {
    for (const input of chartSettingsRoot.querySelectorAll("[data-price-level-param]")) {
      if (syncParameters || !input.dataset.dirty) {
        input.value = chartSettings.priceLevels[input.dataset.priceLevelParam];
        input.setCustomValidity(""); delete input.dataset.dirty;
      }
    }
    renderPriceLevelMethod();
    chartSettingsRoot.querySelector("[data-price-level-enabled]").checked = chartSettings.priceLevels.enabled;
    for (const input of chartSettingsRoot.querySelectorAll("[data-price-level-visible]")) input.checked = chartSettings.priceLevels.visible[input.dataset.priceLevelVisible];
    if (syncParameters) chartSettingsRoot.querySelector(".price-level-status").textContent = "";
    const changedEditor = settingsEditedPane !== chartSettings.activeSubPane || settingsSubSelection !== chartSettings.subIndicator;
    const changedPeriod = settingsPeriod !== timeframe;
    settingsPeriod = timeframe;
    settingsEditedPane = chartSettings.activeSubPane;
    renderSubPaneControls(chartSettingsRoot);
    chartSettingsRoot.querySelector(".active-sub-pane").value = chartSettings.activeSubPane;
    for (const heading of chartSettingsRoot.querySelectorAll(".sub-pane-editing, .sub-parameter-heading")) heading.textContent = "正在编辑副图 " + chartSettings.activeSubPane;
    const parameters = indicatorParameters.resolveParameters(chartSettings, timeframe);
    const subParameters = indicatorParameters.resolveParameters(chartSettings.subPanes[chartSettings.activeSubPane - 1], timeframe);
    chartSettingsRoot.querySelector(".list-breadth-controls").hidden = !isListBreadthPane(chartSettings.subIndicator);
    const industryPriceStats = chartSettings.subIndicator === "industryPriceChange";
    chartSettingsRoot.querySelector("[data-list-breadth-refresh]").textContent = industryPriceStats ? "刷新行业统计" : "刷新列表统计";
    chartSettingsRoot.querySelector(".list-breadth-scope-note").textContent = industryPriceStats
      ? "统计当前股票所属行业全部成员，包含当前股票，历史使用当前成员。不受列表搜索、自选组和市场筛选影响。固定基准回看包含未来基准/区间；缺失基准价、行情或因子时不替代。"
      : "统计当前列表全部分页的股票，指数不计入。固定基准回看包含未来基准/区间；缺失基准价、行情或因子时不替代。";
    renderListPriceSettings(syncParameters);
    renderListThresholdSettings(syncParameters);
    chartSettingsRoot.querySelector(".list-baseline-controls").hidden = chartSettings.subIndicator !== "listBaseline";
    const baselineInput = chartSettingsRoot.querySelector(".list-baseline-date");
    baselineInput.max = closedBaselineLimit();
    if (document.activeElement !== baselineInput || syncParameters || changedEditor) { baselineInput.value = chartSettings.listBaselineDate || ""; baselineInput.setCustomValidity(""); }
    chartSettingsRoot.querySelector(".change-amplitude-filter").hidden = chartSettings.subIndicator !== "changeAmplitude";
    chartSettingsRoot.querySelector(".body-change-controls").hidden = chartSettings.subIndicator !== "bodyChange";
    const bodyInput = chartSettingsRoot.querySelector(".body-change-periods");
    if (document.activeElement !== bodyInput || syncParameters || changedEditor || changedPeriod) {
      bodyInput.value = indicators.bodyChangePeriod(chartSettings, timeframe); bodyInput.setCustomValidity("");
    }
    if (syncParameters || changedEditor || changedPeriod) chartSettingsRoot.querySelector(".body-change-status").textContent = "";
    chartSettingsRoot.querySelector("[data-body-change-unit]").textContent = indicators.periodUnit(timeframe);
    const periodsInput = chartSettingsRoot.querySelector(".change-amplitude-periods");
    if (document.activeElement !== periodsInput || syncParameters || changedEditor || changedPeriod) {
      periodsInput.value = indicators.changeAmplitudePeriod(chartSettings, timeframe);
      periodsInput.setCustomValidity("");
    }
    if (syncParameters || changedEditor || changedPeriod) chartSettingsRoot.querySelector(".change-amplitude-status").textContent = "";
    chartSettingsRoot.querySelector("[data-change-amplitude-unit]").textContent = indicators.periodUnit(timeframe);
    for (const input of chartSettingsRoot.querySelectorAll("[data-amplitude-compare]")) input.value = chartSettings.changeAmplitudeCompare[input.dataset.amplitudeCompare];
    chartSettingsRoot.querySelector("[data-amplitude-highlight]").checked = chartSettings.changeAmplitudeHighlight !== false;
    const ranking = chartSettings.changeAmplitudeRanking || { change: { enabled: chartSettings.changeAmplitudeTop.mode !== "off", percent: chartSettings.changeAmplitudeTop.percent, rank: "max", group: "separate" }, amplitude: { enabled: false, percent: 10, rank: "max" } };
    for (const group of chartSettingsRoot.querySelectorAll("[data-amplitude-ranking]")) for (const input of group.querySelectorAll("[data-rank-field]")) {
      const value = ranking[group.dataset.amplitudeRanking][input.dataset.rankField];
      if (input.type === "checkbox") input.checked = value; else if (document.activeElement !== input || syncParameters) input.value = value;
    }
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
      if (kind === "bodyChange") return descriptions[kind] + ` 当前${PERIODS[timeframe]}计算周期数N：${indicators.bodyChangePeriod(chartSettings, timeframe)}${indicators.periodUnit(timeframe)}。`;
      if (kind === "changeAmplitude") return descriptions[kind] + ` 当前${PERIODS[timeframe]}计算周期数N：${indicators.changeAmplitudePeriod(chartSettings, timeframe)}${indicators.periodUnit(timeframe)}。`;
      const group = indicatorParameters.groupFor(kind);
      return descriptions[kind] + (group ? " 当前" + PERIODS[timeframe] + "参数：" + indicatorParameters.summary(group,
        (descriptions === indicators.subDescriptions ? subParameters : parameters)[group]) + (indicatorParameters.definitions[group].barPeriods ? "（周期单位为当前图表根数）。" : "根。") : "") + (indicatorParameters.priceRoles[kind] ? " 生效价格：" + indicatorParameters.priceSummary(chartSettings, kind) + "。" + (indicatorParameters.priceRoles[kind].high ? "高低价输入倒置的样本留空。" : "") : "");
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
    chartSettingsRoot.querySelector(".chart-gap-enabled").checked = chartSettings.showGaps;
    chartSettingsRoot.querySelector(".chart-gap-limit").value = String(chartSettings.gapLimit);
    syncBackgroundChrome();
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
    for (const button of chartSettingsRoot.querySelectorAll(".main-indicator-button")) button.setAttribute("aria-pressed", String(indicatorParameters.definitions[button.dataset.mainMode]?.barPeriods
      ? chartSettings.overlays.includes(button.dataset.mainMode) : button.dataset.mainMode === mainMode));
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
    renderZigzagSettings(syncParameters);
    const colorLabels = indicators.colorLabelsForPeriod(timeframe), colorNames = indicators.colorNamesForPeriod(timeframe);
    candleStructureSettings.hidden = !indicators.structuralCandleModes[chartSettings.colorMode];
    const candlePatternKey = JSON.stringify(chartSettings.candlePatternColor);
    if (renderedCandlePatternSettings !== candlePatternKey || syncParameters) {
      for (const input of candleStructureSettings.querySelectorAll("[data-candle-pattern-param]")) input.value = chartSettings.candlePatternColor[input.dataset.candlePatternParam];
      candleStructureSettings.querySelector(".candle-structure-status").textContent = "";
      renderedCandlePatternSettings = candlePatternKey;
    }
    engulfingSettings.hidden = !["bullishEngulfing", "bearishEngulfing"].includes(chartSettings.colorMode);
    engulfingSettings.querySelector("select").value = chartSettings.engulfingComparison;
    shockSettings.hidden = chartSettings.colorMode !== "stageShock";
    const shockKey = JSON.stringify(chartSettings.stageShockColor);
    if (renderedShockSettings !== shockKey || syncParameters) {
      for (const input of shockSettings.querySelectorAll("[data-stage-shock-param]")) input.value = chartSettings.stageShockColor[input.dataset.stageShockParam];
      shockSettings.querySelector(".stage-shock-status").textContent = "";
      renderedShockSettings = shockKey;
    }
    amplitudeSettings.hidden = chartSettings.colorMode !== "amplitudeVsChange";
    for (const input of amplitudeSettings.querySelectorAll("[data-amplitude-change]")) input.checked = chartSettings.amplitudeChangeColor.selected.includes(input.dataset.amplitudeChange);
    for (const input of amplitudeSettings.querySelectorAll("[data-amplitude-change-param]")) {
      input.value = input.dataset.amplitudeChangeParam === "lookback" ? indicators.amplitudeChangePeriod(chartSettings, timeframe) : chartSettings.amplitudeChangeColor[input.dataset.amplitudeChangeParam];
      input.setCustomValidity("");
    }
    amplitudeSettings.querySelector(".amplitude-change-status").textContent = "";
    patternSettings.hidden = chartSettings.colorMode !== "volumePattern";
    for (const input of patternSettings.querySelectorAll("[data-volume-pattern]")) input.checked = chartSettings.volumePatternColor.selected.includes(input.dataset.volumePattern);
    for (const input of patternSettings.querySelectorAll("[data-volume-pattern-param]")) {
      input.value = chartSettings.volumePatternColor[input.dataset.volumePatternParam]; input.setCustomValidity("");
    }
    patternSettings.querySelector(".volume-pattern-status").textContent = "";
    const extremaSpec = indicators.extremaColorModes[chartSettings.colorMode];
    chartSettingsRoot.querySelector(".candle-extrema-settings").hidden = !extremaSpec || Boolean(extremaSpec.volumeType);
    chartSettingsRoot.querySelector(".candle-extrema-comparison").value = chartSettings.extremaColorComparison;
    chartSettingsRoot.querySelector(".candle-price-volume-settings").hidden = !extremaSpec?.volumeType;
    chartSettingsRoot.querySelector(".candle-price-volume-price").value = chartSettings.priceVolumeColorPrice;
    chartSettingsRoot.querySelector(".candle-body-change-settings").hidden = chartSettings.colorMode !== "bodyChangeVsChange";
    const colorBodyInput = chartSettingsRoot.querySelector(".candle-body-change-period");
    colorBodyInput.value = indicators.colorBodyChangePeriod(chartSettings, timeframe); colorBodyInput.setCustomValidity("");
    chartSettingsRoot.querySelector("[data-color-body-change-unit]").textContent = indicators.periodUnit(timeframe);
    chartSettingsRoot.querySelector(".candle-body-change-status").textContent = "";
    chartSettingsRoot.querySelector(".candle-ma-settings").hidden = chartSettings.colorMode !== "aboveMa";
    const colorMaInput = chartSettingsRoot.querySelector(".candle-ma-period");
    colorMaInput.value = chartSettings.colorMaPeriod; colorMaInput.setCustomValidity("");
    chartSettingsRoot.querySelector(".candle-ma-status").textContent = "";
    chartSettingsRoot.querySelector(".candle-regression-settings").hidden = chartSettings.colorMode !== "regression";
    const colorRegressionInput = chartSettingsRoot.querySelector(".candle-regression-period");
    colorRegressionInput.value = chartSettings.colorRegressionPeriod; colorRegressionInput.setCustomValidity("");
    chartSettingsRoot.querySelector(".candle-regression-basis").value = chartSettings.colorRegressionBasis;
    chartSettingsRoot.querySelector(".candle-regression-status").textContent = "";
    chartSettingsRoot.querySelector(".candle-gap-settings").hidden = chartSettings.colorMode !== "gapContext";
    const gapSpanInput = chartSettingsRoot.querySelector(".candle-gap-span");
    gapSpanInput.value = chartSettings.gapColorSpan; gapSpanInput.setCustomValidity("");
    chartSettingsRoot.querySelector(".candle-gap-status").textContent = "";
    for (const option of chartSettingsRoot.querySelector(".candle-color-select").options) option.textContent = colorLabels[option.value];
    for (const button of chartSettingsRoot.querySelectorAll("[data-color-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset.colorMode === chartSettings.colorMode));
      button.textContent = colorLabels[button.dataset.colorMode];
      button.title = indicators.structuralCandleModes[button.dataset.colorMode]
        ? colorLabels[button.dataset.colorMode] + "：" + indicators.candlePatternRule(button.dataset.colorMode, chartSettings.candlePatternColor)
        : colorNames[button.dataset.colorMode];
    }
    for (const button of chartSettingsRoot.querySelectorAll("[data-opening-trend]")) {
      button.setAttribute("aria-pressed", String(chartSettings.colorMode === "openingTrend" && chartSettings.openingTrends.includes(button.dataset.openingTrend)));
      button.title = indicators.openingTrendNames[button.dataset.openingTrend] + "：Enter／空格切换选择，方向键及Home／End移动焦点。";
    }
    chartSettingsRoot.querySelector(".candle-color-rule").textContent = (indicators.structuralCandleModes[chartSettings.colorMode]
      ? indicators.structuralCandleModes[chartSettings.colorMode].label + "：" : colorNames[chartSettings.colorMode])
      + (indicators.candlePatternModes[chartSettings.colorMode] ? candlePatternRuleLabel() : "")
      + (indicators.priceLevelColorModes[chartSettings.colorMode] ? "当前参数：" + indicators.priceLevelSummary(chartSettings.priceLevels)
        + "；在图表页的价位线设置中应用参数。" : "")
      + (chartSettings.colorMode === "amplitudeVsChange" ? amplitudeChangeRuleLabel() : "")
      + (chartSettings.colorMode === "volumePattern" ? volumePatternRuleLabel() + "已选" + chartSettings.volumePatternColor.selected.length + "项。" : "")
      + (extremaSpec ? "当前口径：" + (extremaSpec.volumeType ? chartSettings.priceVolumeColorPrice === "close" ? "收盘价" : "最高／最低价"
        : chartSettings.extremaColorComparison === "crossField" ? "整根突破" : "同类价格") + "；价格范围："
        + chartSettings.records.priceRanges[extremaSpec.type].min + "—" + chartSettings.records.priceRanges[extremaSpec.type].max + indicators.recordUnit(timeframe)
        + (extremaSpec.volumeType ? "；量能范围：" + chartSettings.records.volumeRanges[extremaSpec.volumeType].min + "—"
          + chartSettings.records.volumeRanges[extremaSpec.volumeType].max + "根当前周期K线" : "") + "。" : "")
      + (chartSettings.colorMode === "gapContext" ? "当前范围：前后各" + chartSettings.gapColorSpan + "根。" : "")
      + (chartSettings.colorMode === "bodyChangeVsChange" ? "当前配色N=" + indicators.colorBodyChangePeriod(chartSettings, timeframe) + "（" + PERIODS[timeframe] + "）。" : "")
      + (chartSettings.colorMode === "aboveMa" ? "当前均线：MA" + chartSettings.colorMaPeriod + "。" : "")
      + (chartSettings.colorMode === "regression" ? "当前回归周期：" + chartSettings.colorRegressionPeriod + "根；规则：" + indicators.regressionColorBasisNames[chartSettings.colorRegressionBasis] + "。" : "")
      + (indicators.stageColorModes[chartSettings.colorMode] ? "当前范围：" + (() => {
        const range = chartSettings.records.priceRanges[indicators.stageColorModes[chartSettings.colorMode].type];
        return range.min + "—" + range.max + indicators.recordUnit(timeframe);
      })() + "。" : "")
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
    renderColorChrome();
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
  function applyCandleStructureParameters() {
    const status = candleStructureSettings.querySelector(".candle-structure-status");
    try {
      const candlePatternColor = indicators.normalizeCandlePatternColor(Object.fromEntries(
        [...candleStructureSettings.querySelectorAll("[data-candle-pattern-param]")].map(input => [input.dataset.candlePatternParam, input.valueAsNumber])));
      if (applyChartSettings({ ...chartSettings, candlePatternColor })) status.textContent = "K线形态参数已应用。";
    } catch (error) { status.textContent = error.message + "保留上次有效设置和图表结果。"; }
  }
  candleStructureSettings.querySelector(".candle-structure-apply").addEventListener("click", applyCandleStructureParameters);
  candleStructureSettings.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.matches("[data-candle-pattern-param]") && !event.isComposing) {
      event.preventDefault(); event.stopPropagation(); applyCandleStructureParameters();
    }
  });
  function applyStageShockParameters() {
    const status = shockSettings.querySelector(".stage-shock-status");
    try {
      const stageShockColor = indicators.normalizeStageShockColor(Object.fromEntries(
        [...shockSettings.querySelectorAll("[data-stage-shock-param]")].map(input => [input.dataset.stageShockParam, input.valueAsNumber])));
      if (applyChartSettings({ ...chartSettings, stageShockColor })) status.textContent = "阶段剧振参数已应用。";
    } catch (error) { status.textContent = error.message + "保留上次有效设置和图表结果。"; }
  }
  shockSettings.querySelector(".stage-shock-apply").addEventListener("click", applyStageShockParameters);
  shockSettings.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.matches("[data-stage-shock-param]") && !event.isComposing) {
      event.preventDefault(); event.stopPropagation(); applyStageShockParameters();
    }
  });
  function applyAmplitudeChangeParameters() {
    const status = amplitudeSettings.querySelector(".amplitude-change-status");
    const values = Object.fromEntries([...amplitudeSettings.querySelectorAll("[data-amplitude-change-param]")].map(input => [input.dataset.amplitudeChangeParam, input.valueAsNumber]));
    try {
      const { lookback, ...position } = values;
      const amplitudeChangeColor = indicators.normalizeAmplitudeChangeColor({ ...chartSettings.amplitudeChangeColor, ...position,
        periods: { ...chartSettings.amplitudeChangeColor.periods, [timeframe]: lookback } });
      if (applyChartSettings({ ...chartSettings, amplitudeChangeColor })) status.textContent = "振幅大于涨幅参数已应用。";
    } catch (error) { status.textContent = error.message + "保留上次有效设置和图表结果。"; }
  }
  amplitudeSettings.querySelector(".amplitude-change-apply").addEventListener("click", applyAmplitudeChangeParameters);
  amplitudeSettings.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.matches("[data-amplitude-change-param]") && !event.isComposing) {
      event.preventDefault(); event.stopPropagation(); applyAmplitudeChangeParameters();
    }
  });
  function applyVolumePatternParameters() {
    const status = patternSettings.querySelector(".volume-pattern-status");
    const inputs = [...patternSettings.querySelectorAll("[data-volume-pattern-param]")];
    try {
      const volumePatternColor = indicators.normalizeVolumePatternColor({ ...chartSettings.volumePatternColor,
        ...Object.fromEntries(inputs.map(input => [input.dataset.volumePatternParam, input.valueAsNumber])) });
      if (applyChartSettings({ ...chartSettings, volumePatternColor })) status.textContent = "量价形态参数已应用。";
    } catch (error) { status.textContent = error.message; }
  }
  patternSettings.querySelector(".volume-pattern-apply").addEventListener("click", applyVolumePatternParameters);
  patternSettings.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.matches("[data-volume-pattern-param]") && !event.isComposing) {
      event.preventDefault(); applyVolumePatternParameters();
    }
  });
  function applyChartSettings(value, syncParameters = false, message = "图表设置已保存") {
    const status = chartSettingsRoot.querySelector(".indicator-status");
    try {
      let candidate = value;
      if (value.subPanes === chartSettings.subPanes && value.activeSubPane === chartSettings.activeSubPane) {
        const patch = {};
        for (const field of ["subIndicator", "subDisplay", "bodyChangePeriods", "changeAmplitudePeriods", "changeAmplitudeFilter", "changeAmplitudeTop", "changeAmplitudeCompare", "changeAmplitudeRanking", "changeAmplitudeHighlight", "rangeReturnTop", "listBaselineDate", "listPriceStats", "listThresholdStats"]) if (value[field] !== chartSettings[field]) patch[field] = value[field];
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
  function setListBaselineDate(date) {
    const input = chartSettingsRoot.querySelector(".list-baseline-date"), status = chartSettingsRoot.querySelector(".list-baseline-status");
    if (!date || date > closedBaselineLimit()) {
      const message = "请选择已收盘的基准日期，不能晚于当前北京时间。";
      input.setCustomValidity(message); status.textContent = message; input.reportValidity(); return;
    }
    input.setCustomValidity("");
    if (applyChartSettings(indicators.updateSubPane(chartSettings, chartSettings.activeSubPane, { listBaselineDate: date }), false, "基准日期已保存")) status.textContent = "基准 " + date + " 日线收盘 · 固定基准日期回看统计";
  }
  chartSettingsRoot.querySelector(".list-baseline-date").addEventListener("change", event => setListBaselineDate(event.target.value));
  chartSettingsRoot.querySelector(".list-baseline-date").addEventListener("input", event => event.target.setCustomValidity(""));
  chartSettingsRoot.querySelector("[data-list-baseline-window]").addEventListener("click", () => {
    const range = app.querySelector(".stock-view")?.getDateWindow?.();
    setListBaselineDate((range?.labelStart || range?.start || "").slice(0, 10));
  });
  chartSettingsRoot.querySelector("[data-list-breadth-refresh]").addEventListener("click", () => app.querySelector(".stock-view")?.syncListBreadth?.(true));
  const editorStatus = message => { chartSettingsRoot.querySelector(".indicator-status").textContent = message; };
  const zigzagForm = chartSettingsRoot.querySelector(".zigzag-settings");
  let renderedZigzagSettings = "";
  function renderZigzagSettings(sync = false) {
    zigzagForm.hidden = !chartSettings.overlays.includes("zigzag");
    const deviation = indicatorParameters.resolveParameters(chartSettings, timeframe).zigzag.deviation;
    const source = chartSettings.priceSources.overrides.zigzag?.price ?? "inherit";
    const actual = indicatorParameters.priceSummary(chartSettings, "zigzag");
    const key = JSON.stringify([timeframe, deviation, source, actual]);
    if (key !== renderedZigzagSettings || sync) {
      zigzagForm.querySelector("[data-zigzag-deviation]").value = deviation;
      zigzagForm.querySelector("[data-zigzag-source]").value = source;
      zigzagForm.querySelector(".zigzag-status").textContent = "";
      zigzagForm.querySelector(".zigzag-effective").textContent = PERIODS[timeframe] + " · 当前生效：" + deviation + "% · " + actual;
      renderedZigzagSettings = key;
    }
  }
  zigzagForm.addEventListener("submit", event => {
    event.preventDefault();
    const status = zigzagForm.querySelector(".zigzag-status");
    try {
      const zigzag = indicatorParameters.normalizeGroup("zigzag", { deviation: zigzagForm.querySelector("[data-zigzag-deviation]").valueAsNumber }, 12000);
      const source = zigzagForm.querySelector("[data-zigzag-source]").value;
      const priceSources = indicatorParameters.normalizePriceSources({ ...chartSettings.priceSources,
        overrides: { ...chartSettings.priceSources.overrides, zigzag: { price: source } } });
      const next = timeframe === "day" ? { ...chartSettings, dailyParameters: { ...chartSettings.dailyParameters, zigzag } }
        : { ...chartSettings, periodOverrides: { ...chartSettings.periodOverrides, [timeframe]: { ...chartSettings.periodOverrides[timeframe], zigzag } } };
      if (applyChartSettings({ ...next, priceSources }, false, "ZigZag参数已保存")) status.textContent = "ZigZag参数已应用，其他周期自定义幅度和其他指标参数保留。";
    } catch (error) { status.textContent = error.message + "保留上次有效参数。"; }
  });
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
    if (indicatorParameters.definitions[mode]?.barPeriods) {
      applyChartSettings({ ...chartSettings, overlays: chartSettings.overlays.includes(mode)
        ? chartSettings.overlays.filter(key => key !== mode) : [...chartSettings.overlays, mode] });
      return;
    }
    const independent = chartSettings.overlays.filter(key => ["chipCost", "vwma"].includes(key) || indicatorParameters.definitions[key]?.barPeriods);
    const overlays = mode === "none" ? [] : ["chipCost", "vwma"].includes(mode)
      ? [...chartSettings.overlays, mode] : [mode, ...independent];
    applyChartSettings({ ...chartSettings, overlays });
  }
  bindIndicatorStrips(chartSettingsRoot);
  const priceLevelForm = chartSettingsRoot.querySelector(".price-level-settings");
  function markPriceLevelDraft(event) {
    if (!event.target.matches("[data-price-level-param]")) return;
    if (event.type === "change" && event.target.tagName !== "SELECT") return;
    event.target.dataset.dirty = "true";
    for (const input of priceLevelForm.querySelectorAll("[data-price-level-param]")) input.setCustomValidity("");
    renderPriceLevelMethod();
    priceLevelForm.querySelector(".price-level-status").textContent = "参数尚未应用。";
  }
  priceLevelForm.addEventListener("input", markPriceLevelDraft);
  priceLevelForm.addEventListener("change", markPriceLevelDraft);
  priceLevelForm.addEventListener("submit", event => {
    event.preventDefault();
    const inputs = [...priceLevelForm.querySelectorAll("[data-price-level-param]")], status = priceLevelForm.querySelector(".price-level-status");
    try {
      const priceLevels = indicators.normalizePriceLevels({ ...chartSettings.priceLevels,
        ...Object.fromEntries(inputs.filter(input => !input.disabled).map(input => [input.dataset.priceLevelParam, input.tagName === "SELECT" ? input.value : input.valueAsNumber])) });
      for (const input of inputs) { input.setCustomValidity(""); delete input.dataset.dirty; }
      if (applyChartSettings({ ...chartSettings, priceLevels })) status.textContent = "价位线参数已应用。";
    } catch (error) {
      for (const input of inputs) input.setCustomValidity(error.message);
      status.textContent = error.message + "保留上一组有效设置。";
    }
  });
  priceLevelForm.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || !event.target.matches("input[data-price-level-param]")) return;
    event.preventDefault(); priceLevelForm.requestSubmit();
  });
  chartSettingsRoot.addEventListener("change", event => {
    if (!event.target.closest("#chart-indicators, #chart-background-tools, #candle-color-tools, #sub-indicator-tools")) return;
    if (event.target.matches("[data-price-level-enabled]")) applyChartSettings({ ...chartSettings, priceLevels: { ...chartSettings.priceLevels, enabled: event.target.checked } });
    if (event.target.matches("[data-price-level-visible]")) applyChartSettings({ ...chartSettings, priceLevels: { ...chartSettings.priceLevels,
      visible: { ...chartSettings.priceLevels.visible, [event.target.dataset.priceLevelVisible]: event.target.checked } } });
    if (event.target.matches(".chart-background-enabled")) applyChartSettings({ ...chartSettings, showBackgroundBlocks: event.target.checked });
    if (event.target.matches(".chart-gap-enabled")) applyChartSettings({ ...chartSettings, showGaps: event.target.checked });
    if (event.target.matches(".chart-gap-limit")) applyChartSettings({ ...chartSettings, gapLimit: Number(event.target.value) });
    if (event.target.matches(".active-sub-pane")) { selectSubPane(Number(event.target.value)); return; }
    if (event.target.matches(".change-amplitude-top-mode")) {
      const ranking = chartSettings.changeAmplitudeRanking;
      applyChartSettings({ ...chartSettings, changeAmplitudeRanking: ranking ? { ...ranking, change: { ...ranking.change, enabled: event.target.value !== "off" } } : null, changeAmplitudeTop: { ...chartSettings.changeAmplitudeTop, mode: event.target.value } });
    }
    if (event.target.matches("[data-amplitude-compare]")) applyChartSettings({ ...chartSettings, changeAmplitudeCompare: { ...chartSettings.changeAmplitudeCompare, [event.target.dataset.amplitudeCompare]: event.target.value } });
    if (event.target.matches("[data-amplitude-highlight]")) applyChartSettings({ ...chartSettings, changeAmplitudeHighlight: event.target.checked });
    if (event.target.matches("[data-rank-field]")) {
      const ranking = Object.fromEntries([...chartSettingsRoot.querySelectorAll("[data-amplitude-ranking]")].map(group => [group.dataset.amplitudeRanking,
        Object.fromEntries([...group.querySelectorAll("[data-rank-field]")].map(input => [input.dataset.rankField, input.type === "checkbox" ? input.checked : input.type === "number" ? input.valueAsNumber : input.value]))]));
      applyChartSettings({ ...chartSettings, changeAmplitudeRanking: ranking });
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
    if (event.target.matches(".candle-engulfing-comparison")) applyChartSettings({ ...chartSettings, engulfingComparison: event.target.value });
    if (event.target.matches("[data-amplitude-change]")) {
      const selected = [...amplitudeSettings.querySelectorAll("[data-amplitude-change]:checked")].map(input => input.dataset.amplitudeChange);
      applyChartSettings({ ...chartSettings, colorMode: "amplitudeVsChange", amplitudeChangeColor: { ...chartSettings.amplitudeChangeColor, selected } });
    }
    if (event.target.matches("[data-volume-pattern]")) {
      const selected = [...patternSettings.querySelectorAll("[data-volume-pattern]:checked")].map(input => input.dataset.volumePattern);
      applyChartSettings({ ...chartSettings, colorMode: "volumePattern", volumePatternColor: { ...chartSettings.volumePatternColor, selected } });
    }
    if (event.target.matches(".candle-extrema-comparison")) applyChartSettings({ ...chartSettings, extremaColorComparison: event.target.value });
    if (event.target.matches(".candle-price-volume-price")) applyChartSettings({ ...chartSettings, priceVolumeColorPrice: event.target.value });
    if (event.target.matches(".candle-gap-span")) {
      try {
        const settings = indicators.normalizeSettings({ ...chartSettings, gapColorSpan: event.target.valueAsNumber });
        event.target.setCustomValidity(""); applyChartSettings(settings);
      } catch (error) {
        event.target.setCustomValidity(error.message);
        chartSettingsRoot.querySelector(".candle-gap-status").textContent = error.message + "保留上次有效设置。";
        return;
      }
    }
    if (event.target.matches(".candle-body-change-period")) {
      try {
        const settings = indicators.normalizeSettings({ ...chartSettings,
          colorBodyChangePeriods: { ...chartSettings.colorBodyChangePeriods, [timeframe]: event.target.valueAsNumber } });
        event.target.setCustomValidity(""); applyChartSettings(settings);
      } catch (error) {
        event.target.setCustomValidity(error.message);
        chartSettingsRoot.querySelector(".candle-body-change-status").textContent = error.message + "保留上次有效设置和配色结果。";
        return;
      }
    }
    if (event.target.matches(".candle-ma-period")) {
      try {
        const settings = indicators.normalizeSettings({ ...chartSettings, colorMaPeriod: event.target.valueAsNumber });
        event.target.setCustomValidity(""); applyChartSettings(settings);
      } catch (error) {
        event.target.setCustomValidity(error.message);
        chartSettingsRoot.querySelector(".candle-ma-status").textContent = error.message + "保留上次有效设置。";
        return;
      }
    }
    if (event.target.matches(".candle-regression-basis")) applyChartSettings({ ...chartSettings, colorRegressionBasis: event.target.value });
    if (event.target.matches(".candle-regression-period")) {
      try {
        const settings = indicators.normalizeSettings({ ...chartSettings, colorRegressionPeriod: event.target.valueAsNumber });
        event.target.setCustomValidity(""); applyChartSettings(settings);
      } catch (error) {
        event.target.setCustomValidity(error.message);
        chartSettingsRoot.querySelector(".candle-regression-status").textContent = error.message + "保留上次有效设置。";
        return;
      }
    }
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
    if (!event.target.closest("#chart-indicators, #chart-background-tools, #candle-color-tools, #sub-indicator-tools")) return;
    if (event.target.matches(".range-return-top-percent")) {
      const status = chartSettingsRoot.querySelector(".range-return-status"), percent = event.target.valueAsNumber;
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        status.textContent = "Top百分比须为大于0且不超过100的有限数；保留上次有效过滤设置。";
        return;
      }
      if (applyChartSettings({ ...chartSettings, rangeReturnTop: { ...chartSettings.rangeReturnTop, percent } })) status.textContent = "";
      return;
    }
    if (event.target.matches(".body-change-periods")) {
      const input = event.target, n = input.valueAsNumber;
      const status = chartSettingsRoot.querySelector(".body-change-status");
      const message = Number.isInteger(n) && n >= 1 && n <= 12000 ? "" : "实体涨幅计算周期数N须为1—12000的整数；保留上次有效结果。";
      input.setCustomValidity(message);
      if (message) { status.textContent = message; return; }
      if (applyChartSettings({ ...chartSettings, bodyChangePeriods: { ...chartSettings.bodyChangePeriods, [timeframe]: n } })) status.textContent = "";
      return;
    }
    if (event.target.matches(".change-amplitude-periods")) {
      const input = event.target, n = input.valueAsNumber;
      const status = chartSettingsRoot.querySelector(".change-amplitude-status");
      const message = Number.isInteger(n) && n >= 1 && n <= 12000 ? "" : "计算周期数N须为1—12000的整数；保留上次有效结果。";
      input.setCustomValidity(message);
      if (message) { status.textContent = message; return; }
      if (applyChartSettings({ ...chartSettings, changeAmplitudePeriods: { ...chartSettings.changeAmplitudePeriods, [timeframe]: n } })) status.textContent = "";
      return;
    }
    if (event.target.matches(".change-amplitude-top-percent")) {
      const status = chartSettingsRoot.querySelector(".change-amplitude-status"), percent = event.target.valueAsNumber;
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        status.textContent = "Top百分比须为大于0且不超过100的有限数；保留上次有效过滤设置。";
        return;
      }
      const ranking = chartSettings.changeAmplitudeRanking;
      if (applyChartSettings({ ...chartSettings, changeAmplitudeRanking: ranking ? { ...ranking, change: { ...ranking.change, percent } } : null, changeAmplitudeTop: { ...chartSettings.changeAmplitudeTop, percent } })) status.textContent = "";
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
    if (!event.target.closest("#chart-indicators, #chart-background-tools, #candle-color-tools, #sub-indicator-tools")) return;
    const button = event.target.closest("button");
    if (button?.dataset.backgroundMaster) {
      const input = chartSettingsRoot.querySelector(".chart-background-enabled");
      input.checked = button.dataset.backgroundMaster === "on";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (button?.dataset.recordGroup) {
      const input = chartSettingsRoot.querySelector(".record-enabled");
      if (input.checked !== (button.dataset.recordGroup === "on")) input.click();
      return;
    }
    if (button?.dataset.gapGroup) {
      const input = chartSettingsRoot.querySelector(".chart-gap-enabled");
      input.checked = button.dataset.gapGroup === "on";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (button?.dataset.gapLimit) {
      const select = chartSettingsRoot.querySelector(".chart-gap-limit");
      select.value = button.dataset.gapLimit;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (button?.dataset.toggleSubPane) { toggleSubPane(Number(button.dataset.toggleSubPane)); return; }
    if (button?.matches(".range-return-clear")) {
      applyChartSettings({ ...chartSettings, rangeReturnTop: { mode: "off", percent: 10 } });
      chartSettingsRoot.querySelector(".range-return-top-percent").value = "10";
      chartSettingsRoot.querySelector(".range-return-status").textContent = "";
    }
    if (button?.matches(".change-amplitude-clear")) {
      applyChartSettings({ ...chartSettings, changeAmplitudeCompare: { change: "ge", amplitude: "ge" }, changeAmplitudeRanking: null, changeAmplitudeFilter: { change: 0, amplitude: 0 }, changeAmplitudeTop: { mode: "off", percent: 10 } });
      for (const input of chartSettingsRoot.querySelectorAll("[data-change-amplitude-threshold]")) input.value = "0";
      chartSettingsRoot.querySelector(".change-amplitude-top-percent").value = "10";
      chartSettingsRoot.querySelector(".change-amplitude-status").textContent = "";
    }
    if (button?.dataset.colorCategory) {
      colorCategory = button.dataset.colorCategory;
      shownColorMode = chartSettings.colorMode;
      renderColorChrome();
      return;
    }
    if (button?.dataset.colorMode) applyChartSettings({ ...chartSettings, colorMode: button.dataset.colorMode });
    if (button?.dataset.volumePatternAction) {
      const selected = button.dataset.volumePatternAction === "all" ? Object.keys(indicators.volumePatterns) : [];
      applyChartSettings({ ...chartSettings, colorMode: "volumePattern", volumePatternColor: { ...chartSettings.volumePatternColor, selected } });
    }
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
  async function openParameters(vwma = false, sub = false, group = null) {
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); }
      catch { return; }
    }
    selectToolTab(!group && (sub || !vwma && activeView !== "trading" && ["bodyChange", "changeAmplitude"].includes(chartSettings.subIndicator)) ? "subIndicators" : "primary");
    if (narrowLayout) openMobileSidebar("right");
    else if (!sidebarVisibility.right) toggleSidebar("right");
    if (group === "zigzag") {
      const input = zigzagForm.querySelector("[data-zigzag-deviation]");
      input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); return;
    }
    if (activeView === "trading" && !sub && !vwma) { tradingSystem?.editParameters(); return; }
    if (!vwma && chartSettings.subIndicator === "bodyChange") {
      const input = chartSettingsRoot.querySelector(".body-change-periods");
      input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); return;
    }
    if (!vwma && chartSettings.subIndicator === "changeAmplitude") {
      const input = chartSettingsRoot.querySelector(".change-amplitude-periods");
      input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); return;
    }
    if (vwma && !chartSettings.overlays.includes("vwma")) applyChartSettings({ ...chartSettings, overlays: [...chartSettings.overlays, "vwma"] });
    if (!sub) chartSettingsRoot.querySelector(".indicator-advanced").open = true;
    if (sub && chartSettings.subIndicator === "listBaseline") {
      const input = chartSettingsRoot.querySelector(".list-baseline-date");
      input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); return;
    }
    if (sub && isPriceStatsPane(chartSettings.subIndicator)) {
      const input = chartSettingsRoot.querySelector(".list-price-mode");
      input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); return;
    }
    if (sub && chartSettings.subIndicator === "listThreshold") {
      const input = chartSettingsRoot.querySelector(".list-threshold-metric");
      listThresholdControls.scrollIntoView?.({ block: "start" }); input.focus({ preventScroll: true }); return;
    }
    parameterEditor.editCurrent(); if (!sub) mainParameterEditor.editCurrent();
    const input = chartSettingsRoot.querySelector(vwma ? ".indicator-vwma-periods" : sub ? ".sub-parameter-editor input" : ".indicator-parameter-editor input");
    const scope = chartSettingsRoot.querySelector(sub ? ".sub-parameter-editor" : ".indicator-parameter-editor");
    const target = input || scope.querySelector('[data-parameter-target="current"]')
      || chartSettingsRoot.querySelector(sub ? ".sub-indicator-select" : ".main-indicator-select");
    target.scrollIntoView?.({ block: "nearest" }); target.focus({ preventScroll: true });
  }
  for (const [mode, shortcut] of [["rangeReturn", "Alt+U"], ["volume", "Alt+Shift+U"]]) {
    const button = chartSettingsRoot.querySelector(`.sub-indicator-button[data-sub-mode="${mode}"]`);
    button.title += "（" + shortcut + "）";
    button.setAttribute("aria-keyshortcuts", shortcut);
  }
  chartSettingsRoot.querySelector(".vwma-edit").addEventListener("click", () => openParameters(true));
  chartSettingsRoot.querySelector(".parameter-edit").addEventListener("click", () => openParameters());
  chartSettingsRoot.querySelector(".sub-settings-parameter-edit").addEventListener("click", () => openParameters(false, true));
  renderChartSettings();
  if (chartSettingsLoadError) chartSettingsRoot.querySelector(".indicator-status").textContent = "已保存图表设置无效：" + chartSettingsLoadError + " 已使用可用配置或默认设置。";
  tradingSystem = window.createTradingSystem({ settingsRoot: document.getElementById("trading-settings"), resultsRoot: document.getElementById("trading-system"), apiBase: API_BASE, request: requestData,
    getChartPanel: () => app.querySelector(".chart-panel"),
    getChartSettings: () => indicators.normalizeSettings(chartSettings),
    onMarkerStyle: setMarkerStyle,
    getChartWindow: () => app.querySelector(".stock-view")?.getDateWindow?.(),
    onChartWindowChange: (start, count) => app.querySelector(".stock-view")?.setDateWindow?.(start, count),
    getReferenceMarkers: ({ stock, period }, dates) => referenceMarkersForDates(stock, period, dates),
    onResult: (result, display) => app.querySelector(".stock-view")?.setTradingResult?.(result, display),
    onEditRisk: async () => { if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { return; } } selectToolTab("primary"); if (narrowLayout) openMobileSidebar("right"); else if (!sidebarVisibility.right) toggleSidebar("right"); tradingSystem.editRisk(); },
    onLocate: index => app.querySelector(".stock-view")?.focusBar?.(index), onReturnToChart: () => focusChart(),
    getScope: () => ({ stocks: filteredStocks(), codes: filteredStocks().map(s => s.key).filter(k => /^\d{6}$/.test(k)), label: baseScopeLabel() }),
    getAdjustment: () => adjustment,
    openStock: openQuoteStock,
    onSendComparison: keys => {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => instrumentForKey(k));
      for (const k of list) comparisonAddedStocks.add(k);
      showView("comparison"); queuePreferenceSave();
    },
    onAddBasket: keys => {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => instrumentForKey(k));
      if (list.length) researchBasket?.add(list);
    } });
  let preparedScheme = null;
  window.createResearchTools({ root: document.getElementById("research-tools"), year: YEAR,
    capture() {
      if (loading || !activeKey || app.getAttribute("aria-busy") === "true") throw new Error("请等待当前行情加载后保存方案。");
      return { view: activeView, stock: activeKey, adjustment,
        industryIndex: { type: industryIndexType, baselineDate: industryBaselineDate },
        comparisonStock: stockComparison.getHighlighted(),
        comparisonSelectionCleared: stockComparison.isSelectionCleared(),
        comparisonBaselineDate: stockComparison.getBaselineDate(),
        comparisonCurve: stockComparison.getComparisonCurve(),
        comparisonStats: stockComparison.getComparisonStats(),
        comparisonAddedStocks: [...comparisonAddedStocks],
        comparisonFilter: comparisonFilter.capture(),
        filters: { category, otherCategory, market, listSearch: search.value, listPage: page, favoriteGroup: favoriteStore.active, resonanceGroup: bankResonanceGroup, groups: Object.fromEntries(groupSelections) },
        chart: { ...views.get(stockCacheKey())?.captureState?.(), period: selectedBasePeriod(), cycleEnabled: timeframe === "cycle", cycleBasePeriod, cycleBasis, priceScale, selectedTimes: [...selectionForPeriod(timeframe)], indicators: indicators.normalizeSettings(chartSettings) },
        referenceMarkers: chartMarkers.getSettings(), dailyThresholds: window.dailyReturnStats.getSettings(), statistics: marketStatistics.captureState(activeView === "statistics" && statisticsTab !== "indicators" && statisticsTab !== "ma-bull"),
        statisticsTab, indicatorStatistics: indicatorStatistics.captureState(),
        ...(maBullStatistics ? { maBullStatistics: maBullStatistics.captureState() } : {}),
        statisticsMarkers: chartStatisticsMarkers.getSettings(),
        stockEventMarkers: stockEventMarkers.getSettings(), customTimeMarkers: customTimeMarkers.getSettings(),
        ...(activeView === "trading" ? { trading: tradingSystem.capture() } : {}) };
    },
    async validate(value) {
      if (!value || !["chart", "statistics", "trading", "comparison", "quotes"].includes(value.view) || !["qfq", "hfq", "none"].includes(value.adjustment)
        || !value.filters || !Object.hasOwn(CATEGORY_NAMES, value.filters.category) || !["all", "sh", "sz", "bj"].includes(value.filters.market)
        || (value.filters.listSearch !== undefined && typeof value.filters.listSearch !== "string")
        || (value.filters.listPage !== undefined && (!Number.isInteger(value.filters.listPage) || value.filters.listPage < 0))
        || (value.filters.search !== undefined && typeof value.filters.search !== "string") || !value.filters.groups || typeof value.filters.groups !== "object") throw new Error("方案筛选设置无效。");
      if (value.filters.favoriteGroup !== undefined && (!Number.isInteger(value.filters.favoriteGroup) || value.filters.favoriteGroup < 0 || value.filters.favoriteGroup >= 9)) throw new Error("方案自选组设置无效。");
      if (value.filters.resonanceGroup !== undefined && !isResonanceGroup(value.filters.resonanceGroup)) throw new Error("方案共振分组设置无效。");
      if (value.filters.otherCategory !== undefined && !isOtherCategory(value.filters.otherCategory)) throw new Error("方案其他分类设置无效。");
      const [catalog, categories] = await Promise.all([requestData("/api/stocks"), requestData("/api/groups")]);
      if (value.comparisonBaselineDate != null && value.comparisonBaselineDate !== "" && !comparisonBaselineValue(value.comparisonBaselineDate)) throw new Error("方案0轴日期无效。");
      if (value.comparisonCurve !== undefined && !validComparisonCurve(value.comparisonCurve)) throw new Error("方案对比曲线模式或跨度无效。");
      if (value.comparisonAddedStocks !== undefined && (!Array.isArray(value.comparisonAddedStocks)
        || value.comparisonAddedStocks.some(key => typeof key !== "string" || !(/^\d{6}$/.test(key) || isIndexKey(key))))) throw new Error("方案新增对比对象设置无效。");
      if (value.comparisonFilter !== undefined) comparisonFilter.validate(value.comparisonFilter);
      if (value.comparisonStats !== undefined) window.ComparisonStats.validate(value.comparisonStats);
      if (value.industryIndex !== undefined && (!["original", "equal", "median"].includes(value.industryIndex?.type)
        || value.industryIndex.baselineDate && !/^\d{4}-\d{2}-\d{2}$/.test(value.industryIndex.baselineDate)
        || value.industryIndex.type !== "original" && !value.industryIndex.baselineDate)) throw new Error("方案行业指数设置无效。");
      if (value.industryIndex?.baselineDate || isIndexCategory(value.filters.category) || [value.stock, value.comparisonStock, ...(value.comparisonAddedStocks || [])].some(isIndexKey)) {
        await loadIndustryIndices();
        if (industryIndicesState !== "ready") throw new Error("方案指数目录读取失败：" + industryIndicesError);
      }
      if (value.industryIndex?.baselineDate && !industryCalendar.includes(value.industryIndex.baselineDate)) throw new Error("方案行业基准日期须为已收盘交易日。");
      const validInstruments = new Set([...catalog.stocks, ...marketIndices, ...industryIndices, ...conceptIndices, ...customIndices].map(stock => stock.key));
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
      if (value.maBullStatistics !== undefined && maBullStatistics) maBullStatistics.validateState(value.maBullStatistics);
      if (value.statisticsMarkers !== undefined) chartStatisticsMarkers.validateSettings(value.statisticsMarkers);
      if (value.stockEventMarkers !== undefined) stockEventMarkers.validateSettings(value.stockEventMarkers);
      if (value.customTimeMarkers !== undefined) customTimeMarkers.validateSettings(value.customTimeMarkers);
      if (value.statisticsTab !== undefined && !["slots", "indicators", "segments", "ma-bull"].includes(value.statisticsTab)) throw new Error("方案统计页签无效。");
      if (value.trading !== undefined) tradingSystem.validate(value.trading);
      if (value.chart.dailyComparison && ["a", "b"].some(key => typeof value.chart.dailyComparison[key] !== "string")) throw new Error("方案每日对比区间无效。");
      await marketStatistics.validateState(value.statistics);
      preparedScheme = { catalog, categories };
    },
    async restore(value) {
      industryIndexType = value.industryIndex?.type || "original";
      industryBaselineDate = value.industryIndex?.baselineDate || industryBaselineDate; industryBaselineError = "";
      document.getElementById("industry-baseline-date").value = industryBaselineDate;
      selectionVersion++; selectionRequest?.abort();
      for (const view of views.values()) view.dispose?.(); views.clear(); summaries.clear();
      stocks = preparedScheme.catalog.stocks; groupsVersion++;
      const valid = new Set(stocks.map(stock => stock.key));
      const validInstruments = new Set([...valid, ...marketIndices.map(index => index.key), ...industryIndices.map(index => index.key), ...conceptIndices.map(index => index.key), ...customIndices.map(index => index.key)]);
      stockComparison.setBaselineDate(value.comparisonBaselineDate || "");
      comparisonBaselineDate = stockComparison.getBaselineDate();
      stockComparison.setComparisonCurve(value.comparisonCurve);
      comparisonCurve = stockComparison.getComparisonCurve();
      stockComparison.setComparisonStats(value.comparisonStats, { openInformation: false });
      comparisonAddedStocks.clear();
      comparisonFilter.activate(false); comparisonFilter.restore(value.comparisonFilter);
      for (const key of value.comparisonAddedStocks || []) if (validInstruments.has(key)) comparisonAddedStocks.add(key);
      groups = Object.fromEntries(["industry", "concept", "board", "style"].map(kind => [kind, preparedScheme.categories.groups[kind].map(group => ({ ...group, section: group.section || CATEGORY_NAMES[kind], members: new Set(group.codes.filter(code => valid.has(code))) }))]));
      groupsState = "ready"; groupWarnings = preparedScheme.categories.meta?.warnings || {};
      tdxWatchlist = (preparedScheme.categories.watchlist || []).filter(code => valid.has(code));
      category = value.filters.category; market = value.filters.market; search.value = (value.filters.listSearch || "").slice(0, 200);
      otherCategory = isOtherCategory(category) ? category : isOtherCategory(value.filters.otherCategory) ? value.filters.otherCategory : "all";
      if (isResonanceGroup(value.filters.resonanceGroup)) bankResonanceGroup = value.filters.resonanceGroup;
      if (value.filters.favoriteGroup !== undefined) favoriteStore.select(value.filters.favoriteGroup);
      favorites = favoriteStore.current.members;
      groupSelections.clear(); for (const [kind, id] of Object.entries(value.filters.groups)) if (groups[kind]?.some(group => group.id === id)) groupSelections.set(kind, id);
      adjustment = value.adjustment; adjustmentSelect.value = adjustment; page = Number.isInteger(value.filters.listPage) && value.filters.listPage >= 0 ? value.filters.listPage : 0;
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
      if (["resonance", "customIndices"].includes(category)) void loadBankResonance();
      await marketStatistics.restoreState(value.statistics);
      statisticsTab = value.statisticsTab || "slots";
      if (value.indicatorStatistics !== undefined) indicatorStatistics.restoreState(value.indicatorStatistics);
      if (value.maBullStatistics !== undefined && maBullStatistics) maBullStatistics.restoreState(value.maBullStatistics);
      if (value.statisticsMarkers !== undefined) chartStatisticsMarkers.restoreSettings(value.statisticsMarkers);
      if (value.stockEventMarkers !== undefined) stockEventMarkers.restoreSettings(value.stockEventMarkers);
      if (value.customTimeMarkers !== undefined) customTimeMarkers.restoreSettings(value.customTimeMarkers);
      await selectStock(value.stock, false, false, value.referenceMarkers !== undefined);
      if (value.trading !== undefined) tradingSystem.restore(value.trading);
      showView(value.view, { followComparisonSelection: false });
      const restoredStats = stockComparison.getComparisonStats();
      if (value.view === "comparison" && restoredStats.enabled && !restoredStats.showTooltip) stockComparison.openStatisticsInformation();
      if (value.comparisonSelectionCleared === true) stockComparison.highlight(null);
      else if (value.view === "comparison" && value.comparisonStock) stockComparison.highlight(value.comparisonStock, true, false);
      preparedScheme = null;
    }
  });
  for (const type of ["click", "input", "change", "keydown", "toggle"]) document.addEventListener(type, queuePreferenceSave, type === "toggle");
  quoteTable = window.createQuoteTable({ root: document.getElementById("stock-quotes"),
    getAnalysisContext: () => {
      const quoteParameters = {};
      const activePane = chartSettings.subPanes[chartSettings.activeSubPane - 1];
      for (const pane of [...chartSettings.subPanes].reverse().concat([...chartSettings.subPanes].reverse().filter(pane => pane.visible), activePane)) quoteParameters[pane.subIndicator] = {
        dailyParameters: pane.dailyParameters, periodOverrides: pane.periodOverrides, changeAmplitudePeriods: pane.changeAmplitudePeriods };
      return { adjust: adjustment, parameters: { version: chartSettings.version, dailyParameters: chartSettings.dailyParameters,
        periodOverrides: chartSettings.periodOverrides, priceSources: chartSettings.priceSources,
        changeAmplitudePeriods: chartSettings.changeAmplitudePeriods, chipSource: chartSettings.chipSource,
        chipLookback: chartSettings.chipLookback, chipLines: chartSettings.chipLines, quoteParameters } };
    },
    onAdjustment: value => { adjustment = value; adjustmentSelect.value = value; queuePreferenceSave(); },
    request: window.KlineRequests.createClient({ base: API_BASE, concurrency: 2, timeout: 90000 }).request,
    getScope: () => ({ stocks: filteredStocks(), label: normalizeSearch(search.value) ? baseScopeLabel() + " · 名单内搜索“" + search.value.trim() + "”" : baseScopeLabel() }),
    getGroups: () => ({ names: favoriteStore.groups.map(group => group.name), active: favoriteStore.active }),
    getMembership: key => ({ included: baseFilteredStocks().some(stock => stock.key === key), label: baseScopeLabel() }),
    onGroup: index => { favoriteStore.select(index); favorites = favoriteStore.current.members; selectCategory("favorites", true); favoriteManager?.sync(); },
    onSelect: key => { const index = filteredStocks().findIndex(stock => stock.key === key); if (index >= 0) page = Math.floor(index / PAGE_SIZE); updateQuoteTitle(); renderNavigation(); },
    onProgress: renderNavigation, onSave: queuePreferenceSave,
    onOpen: openQuoteStock, onManage: () => favoriteManager.open(document.querySelector("[data-quote-manage]")),
    getCategory: () => category,
    onScopePreset: preset => {
      search.value = "";
      if (preset === "favorites") selectCategory("favorites", true);
      else if (preset === "resonance") selectCategory("resonance", true);
      else selectCategory("all", true);
    },
    onSendComparison: keys => {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => instrumentForKey(k));
      for (const k of list) comparisonAddedStocks.add(k);
      showView("comparison"); queuePreferenceSave();
    },
    onAddBasket: keys => {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => instrumentForKey(k));
      if (list.length) researchBasket?.add(list);
    },
    onAddFavorites: keys => {
      const allowed = new Set(favoriteInstruments().map(stock => stock.key));
      const list = (Array.isArray(keys) ? keys : [keys]).filter(k => allowed.has(k));
      if (list.length) { favoriteStore.add(list); favoritesChanged(); loadStatus.textContent = `已将 ${list.length} 项标的加入${favoriteStore.current.name}`; }
    },
    saved: savedQuoteState, escapeHTML });
  window.addEventListener("pagehide", savePagePreferences);
  window.addEventListener("beforeunload", savePagePreferences);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") savePagePreferences(); });
  window.KlineAppReady = true;
  initialize();
})();
