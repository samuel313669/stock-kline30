(() => {
  "use strict";
  const TIMES = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"];
  const DEFAULT_WINDOW_DAYS = 60;
  const TODAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const YEAR = TODAY.slice(0, 4);
  const app = document.getElementById("app");
  const stockList = document.getElementById("stock-list");
  const search = document.getElementById("stock-search");
  const loadStatus = document.getElementById("load-status");
  const adjustmentSelect = document.getElementById("adjustment");
  const shortcutHelp = document.getElementById("shortcut-help");
  const shortcutsEnabled = document.getElementById("shortcuts-enabled");
  const API_BASE = location.protocol === "file:" ? "http://127.0.0.1:8765" : "";
  const PAGE_SIZE = 60;
  const views = new Map();
  // Visibility and requested zoom are shared; each stock keeps its date position.
  const selected = new Set(TIMES);
  let sharedWindowDays = DEFAULT_WINDOW_DAYS;
  const viewStates = new Map();
  const summaries = new Map();
  let selectionRequest = null;
  let stocks = [];
  let activeKey = null;
  let loading = false;
  let page = 0;
  let market = "all";
  let adjustment = "qfq";
  let selectionVersion = 0;
  let activeView = "chart";
  let marketStatistics = null;
  let referenceMarkers = new Map();
  const indicators = window.KlineIndicators;
  const INDICATORS_KEY = "kline30.chart-indicators.v1";
  let chartSettings = indicators.defaults();
  try {
    const savedIndicators = JSON.parse(localStorage.getItem(INDICATORS_KEY));
    if (savedIndicators) chartSettings = indicators.normalizeSettings(savedIndicators);
  } catch { /* Invalid or unavailable preferences use the standard chart. */ }
  const LAYOUT_KEY = "kline30.layout.v1";
  let sidebarVisibility = { left: true, right: true };
  try {
    const savedLayout = JSON.parse(localStorage.getItem(LAYOUT_KEY));
    if (typeof savedLayout?.left === "boolean" && typeof savedLayout?.right === "boolean") sidebarVisibility = { left: savedLayout.left, right: savedLayout.right };
  } catch { /* Unavailable preferences keep both sidebars visible. */ }
  function renderLayout() {
    document.getElementById("stock-navigation").hidden = !sidebarVisibility.left;
    document.getElementById("chart-tools").hidden = !sidebarVisibility.right;
    document.querySelector(".layout").classList.toggle("left-hidden", !sidebarVisibility.left);
    document.querySelector(".workspace-grid").classList.toggle("right-hidden", !sidebarVisibility.right);
    for (const [side, label] of [["left", "左侧栏"], ["right", "右侧栏"]]) {
      const button = document.getElementById("toggle-" + side + "-sidebar");
      button.setAttribute("aria-pressed", String(sidebarVisibility[side]));
      button.title = (sidebarVisibility[side] ? "隐藏" : "显示") + label;
    }
    app.querySelector(".stock-view")?.syncVisibility?.();
  }
  for (const side of ["left", "right"]) document.getElementById("toggle-" + side + "-sidebar").addEventListener("click", () => {
    sidebarVisibility[side] = !sidebarVisibility[side];
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(sidebarVisibility)); } catch { /* Keep the current layout in memory. */ }
    renderLayout();
  });
  renderLayout();
  const FAVORITES_KEY = "kline30.favorites.v1";
  const CATEGORY_NAMES = { all: "全部", favorites: "自选", industry: "行业", concept: "概念", board: "板块", style: "风格" };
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

  const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const direction = value => value > 0 ? "up" : value < 0 ? "down" : "flat";
  const signed = value => (value > 0 ? "+" : "") + (Math.abs(value) < .005 ? 0 : value).toFixed(2);
  const markerSourceText = source => source.name + " " + signed(source.change) + "%"
    + (Number.isFinite(source.amplitude) ? " · 振幅 " + source.amplitude.toFixed(2) + "%" : "")
    + (source.reasons?.length ? "（" + source.reasons.map(key => ({ up: "上涨", down: "下跌", amplitude: "振幅" })[key]).join("、") + "触发）" : "");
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
  function returnColor(change, side = change > 0 ? "up" : "down", palettes = PRICE_COLORS) {
    const magnitude = Math.min(20, Math.abs(change));
    const upper = Math.max(1, COLOR_LEVELS.findIndex(level => level >= magnitude));
    const fraction = (magnitude - COLOR_LEVELS[upper - 1]) / (COLOR_LEVELS[upper] - COLOR_LEVELS[upper - 1]);
    const rgb = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    const palette = palettes[side];
    const lowerColor = rgb(palette[upper - 1]), upperColor = rgb(palette[upper]);
    return "#" + lowerColor.map((channel, i) => Math.round(channel + (upperColor[i] - channel) * fraction).toString(16).padStart(2, "0")).join("");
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
  function fmtVol(value) {
    if (value >= 1e8) return (value / 1e8).toFixed(2) + "亿";
    if (value >= 1e4) return (value / 1e4).toFixed(2) + "万";
    return Math.round(value).toLocaleString("zh-CN");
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
      const bars = stock.bars.map(b => {
        if (!Array.isArray(b) || b.length < 7 || !/^\d{4}-\d{2}-\d{2}$/.test(b[0]) || !TIMES.includes(b[1]) ||
            !b.slice(2, 7).every(Number.isFinite) || b.slice(2, 6).some(v => v <= 0) || b[6] < 0) {
          throw new Error(stock.name + " 存在无效的K线数据。请检查后重试。");
        }
        const baseline = stock.previousCloses?.[b[0]];
        return { date: b[0], time: b[1], o: b[2], h: b[3], l: b[4], c: b[5], v: b[6],
          previousClose: Number.isFinite(baseline?.close) && baseline.close > 0 ? baseline.close : null,
          previousCloseDate: baseline?.date || null };
      }).filter(b => b.date >= YEAR + "-01-01" && b.date <= TODAY)
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      bars.forEach((bar, i) => { bar.i = i; });
      return { key, name: stock.name, code: stock.code, bars, meta: stock.meta };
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

  function findPriceGaps(bars) {
    const gaps = [];
    for (let i = 1; i < bars.length; i++) {
      const previous = bars[i - 1], current = bars[i];
      const adjacent = previous.date === current.date
        ? TIMES.indexOf(current.time) === TIMES.indexOf(previous.time) + 1
        : previous.time === TIMES[TIMES.length - 1] && current.time === TIMES[0];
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

  function filteredStocks() {
    const query = normalizeSearch(search.value);
    const group = currentGroup();
    const byKey = new Map(stocks.map(stock => [stock.key, stock]));
    const candidates = category === "favorites" ? [...favorites].map(key => byKey.get(key)).filter(Boolean) : stocks;
    return candidates.filter(stock => (market === "all" || stock.exchange === market) &&
      (!group || group.members.has(stock.key)) &&
      matchesSearch([stock.name, stock.code, ...(stock.searchKeys || [])], query));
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
    button.setAttribute("aria-pressed", String(favorites.has(activeKey)));
    button.textContent = favorites.has(activeKey) ? "★ 已自选" : "☆ 加入自选";
    button.setAttribute("aria-label", stock ? (favorites.has(activeKey) ? "移出自选 " : "加入自选 ") + stock.name : "加入自选");
  }

  function renderGroupControls() {
    const hasGroups = Object.hasOwn(groups, category);
    document.getElementById("group-panel").hidden = category === "all";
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
      }
    }
  }

  function renderNavigation() {
    const matches = filteredStocks();
    const totalPages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(page, totalPages - 1);
    stockList.replaceChildren();
    for (const stock of matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = document.createElement("div");
      row.className = "stock-row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "stock-nav";
      button.dataset.key = stock.key;
      button.setAttribute("aria-label", "查看" + stock.name + " " + stock.code);
      button.setAttribute("aria-current", String(stock.key === activeKey));
      const summary = summaries.get(stock.key + ":" + adjustment);
      button.innerHTML = `<span class="nav-line"><strong>${escapeHTML(stock.name)}</strong><span class="nav-change ${summary ? direction(summary.change) : "flat"}">${summary ? signed(summary.change) + "%" : "—"}</span></span><span class="nav-line"><span>${escapeHTML(stock.code)}</span><span class="nav-price${summary ? "" : " unloaded"}">${summary ? summary.close.toFixed(2) : "点击加载"}</span></span>`;
      button.addEventListener("click", () => selectStock(stock.key));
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
      stockList.appendChild(row);
    }
    document.getElementById("stock-count").textContent = matches.length === stocks.length ? stocks.length : matches.length + "/" + stocks.length;
    document.getElementById("search-empty").hidden = matches.length > 0 || !stocks.length;
    document.getElementById("search-empty").textContent = category === "favorites" && !favorites.size ? "暂无自选，点击股票旁的 ☆ 添加。" : "当前筛选下没有匹配的股票";
    document.getElementById("nav-page").textContent = (page + 1) + " / " + totalPages;
    document.getElementById("nav-prev").disabled = page === 0;
    document.getElementById("nav-next").disabled = page === totalPages - 1;
    document.getElementById("nav-pagination").hidden = !stocks.length;
    updateFavoriteControls();
    marketStatistics?.scopeChanged();
  }

  function filterNavigation() {
    page = 0;
    renderNavigation();
    stockList.scrollTop = 0;
  }

  async function selectFromKeyboard(stock, index) {
    if (!stock) return;
    page = Math.floor(index / PAGE_SIZE);
    await selectStock(stock.key);
    if (activeKey !== stock.key) return;
    stockList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function stepStock(step) {
    const matches = filteredStocks();
    if (!matches.length) return;
    const current = matches.findIndex(stock => stock.key === activeKey);
    const next = current < 0 ? (step > 0 ? 0 : matches.length - 1) : Math.max(0, Math.min(matches.length - 1, current + step));
    if (next !== current) selectFromKeyboard(matches[next], next);
  }

  function showView(view) {
    activeView = view;
    window.KlineDataStatus?.setContext({ view });
    app.hidden = view !== "chart";
    document.querySelector(".data-toolbar").hidden = view !== "chart";
    document.getElementById("chart-reference-markers").hidden = view !== "chart";
    document.getElementById("chart-indicators").hidden = view !== "chart";
    document.getElementById("market-statistics").hidden = view !== "statistics";
    document.getElementById("stats-shortcuts").hidden = view !== "statistics";
    for (const button of document.querySelectorAll("[data-view]")) button.setAttribute("aria-pressed", String(button.dataset.view === view));
    if (view === "statistics") {
      document.title = "全市场时段统计 · K线研究台";
      marketStatistics?.activate();
    } else {
      const stock = stocks.find(s => s.key === activeKey);
      document.title = (stock ? stock.name + " · " : "") + "30分钟K线分析";
      app.querySelector(".stock-view")?.syncVisibility?.();
    }
  }

  async function selectStock(key, refresh = false, reveal = true, preserveMarkerSources = false) {
    const stock = stocks.find(item => item.key === key);
    if (!stock) return;
    if (reveal && activeView !== "chart") showView("chart");
    const version = ++selectionVersion;
    selectionRequest?.abort();
    selectionRequest = new AbortController();
    const signal = selectionRequest.signal;
    for (const previous of views.values()) previous.pause?.();
    const mode = adjustment;
    const cacheKey = key + ":" + mode;
    activeKey = key;
    chartMarkers.setStockContext(stock, groups.industry.filter(group => group.members.has(key)), preserveMarkerSources);
    window.KlineDataStatus?.setContext({ stock: key });
    if (activeView === "chart") document.title = stock.name + " · 30分钟K线分析";
    renderNavigation();
    if (refresh) {
      for (const candidate of [...views.keys()]) {
        if (candidate.startsWith(key + ":")) {
          views.get(candidate).dispose?.();
          views.delete(candidate);
          viewStates.delete(candidate);
          summaries.delete(candidate);
        }
      }
    }
    app.setAttribute("aria-busy", "true");
    try {
      if (!views.has(cacheKey)) {
        app.innerHTML = `<section class="state-panel" role="status"><span class="spinner" aria-hidden="true"></span><h2>正在加载${escapeHTML(stock.name)}</h2><p>读取通达信今年的行情${mode === "none" ? "" : "，并获取 Tushare 复权因子"}…</p></section>`;
        const payload = await requestData(`/api/stocks/${encodeURIComponent(key)}?year=${YEAR}&adjust=${mode}${refresh ? "&refresh=1" : ""}`, { signal });
        if (version !== selectionVersion) return;
        const data = normalizeData({ [key]: payload })[0];
        const first = data.bars[0], last = data.bars.at(-1);
        if (last) summaries.set(cacheKey, { close: last.c, change: (last.c - first.o) / first.o * 100 });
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
      view.syncVisibility?.();
      renderNavigation();
      loadStatus.textContent = stocks.length + " 只 · 通达信 / Tushare";
    } catch (error) {
      if (version !== selectionVersion || error.cancelled) return;
      app.innerHTML = `<section class="state-panel" role="alert"><h2>${escapeHTML(stock.name)}加载失败</h2><p>${escapeHTML(error.message)}</p><button class="btn retry-stock" type="button">重试这只股票</button></section>`;
      app.querySelector(".retry-stock").addEventListener("click", () => selectStock(key));
      loadStatus.textContent = "当前股票加载失败 · 可选择其他股票";
    } finally {
      if (version === selectionVersion) app.setAttribute("aria-busy", "false");
    }
  }

  function buildStock(stock, cacheKey, refresh = false) {
    const card = document.createElement("article");
    card.className = "stock-view";
    const bars = stock.bars;
    if (!bars.length) {
      card.innerHTML = `<section class="state-panel"><h2>${escapeHTML(stock.name)}暂无${YEAR}年K线数据</h2><p>${escapeHTML(stock.meta?.notice || "请更新今年的行情数据，或从左侧选择其他股票。")}</p></section>`;
      return card;
    }
    const first = bars[0], last = bars[bars.length - 1];
    const dates = [...new Set(bars.map(b => b.date))];
    const dateBounds = new Map();
    bars.forEach((bar, index) => {
      const bound = dateBounds.get(bar.date);
      if (bound) bound.end = index + 1; else dateBounds.set(bar.date, { start: index, end: index + 1 });
    });
    const chartNodes = new Map();
    let indicatorKey = null, indicatorData = null;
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
    const priceGaps = findPriceGaps(bars);
    let recentGaps = [];
    let activeGapId = null;

    card.innerHTML = `
      <header class="stock-heading">
        <div class="stock-name"><h2>${escapeHTML(stock.name)}</h2><span class="stock-code">${escapeHTML(stock.code)}</span></div>
        <div class="latest" title="截至 ${last.date} ${last.time}"><small>最新收盘</small><strong>${last.c.toFixed(2)}</strong><span>元</span></div>
      </header>
      <div class="window-toolbar"><strong class="window-range" aria-live="polite"></strong><div class="window-actions"><button class="btn first-window" type="button">回到年初</button><button class="btn previous-window" type="button">← 前10天</button><button class="btn next-window" type="button">后10天 →</button><button class="btn latest-window" type="button">回到最新</button></div></div>
      <div class="range-toolbar" role="group" aria-label="缩放日期范围"><div class="range-presets"><span class="section-note">范围 / 交易日</span>${[1, 5, 20, 60, 120].filter(days => days < dates.length).map(days => `<button class="btn range-preset" type="button" data-days="${days}" aria-pressed="false">${days}天</button>`).join("")}<button class="btn range-preset" type="button" data-days="${dates.length}" aria-pressed="false">全年</button></div><div class="zoom-actions"><span class="zoom-size"></span><button class="btn zoom-in" type="button" aria-label="放大图表" title="减少显示天数，查看细节">＋ 放大</button><button class="btn zoom-out" type="button" aria-label="缩小图表" title="增加显示天数，查看更多行情">－ 缩小</button><button class="btn reset-zoom" type="button" title="恢复最近60个交易日">重置范围</button></div></div>
      <section class="metrics-grid" aria-label="当前日期窗口统计"></section>
      <section class="panel" aria-label="K线图表">
        <div class="section-heading"><h3>价格走势 <span class="period-tag">30分钟</span></h3><div class="chart-legend"><span><i class="up-dot"></i>高于昨收</span><span><i class="down-dot"></i>低于昨收</span><span title="按相对昨收的幅度连续加深，20%及以上为最深色"><i class="color-depth-dot"></i>幅度越大越深</span><span><i class="flat-dot"></i>等于昨收 / 缺昨收</span><span><i class="previous-close-dot"></i>每日昨收</span><span><i class="gap-dot gap-up-dot"></i>向上跳空</span><span><i class="gap-dot gap-down-dot"></i>向下跳空</span><span title="涨跌幅条件达标时按当日涨跌幅着色，幅度越大越深；多来源优先涨跌幅达标来源"><i class="reference-marker-dot"></i>指数涨跌触发 · 红涨绿跌</span><span title="仅振幅达标时按来源指数当天涨跌分色：橙涨、蓝跌、紫色平盘；振幅越大越深，多来源取最大振幅"><i class="reference-amplitude-dot"></i>仅振幅触发 · 橙涨蓝跌</span><span><i class="reference-amplitude-flat-dot"></i>振幅触发 · 平盘</span></div></div>
        <div class="indicator-legend" aria-label="叠加指标图例" hidden></div>
        <div class="record-legend" aria-label="日背景图例" hidden></div>
        <div class="chart-wrap"><div class="chart-scroll" tabindex="0" role="group" aria-label="左右方向键移动K线游标，Shift加左右方向键或拖动移动日期窗口" aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Escape"><svg class="chart-svg" viewBox="0 0 1200 600" role="img" aria-label="${escapeHTML(stock.name)}30分钟K线与成交量"></svg></div><div class="tooltip"></div></div>
        <p class="gap-location" role="status" hidden></p>
        <p class="chart-help">点击K线定位游标 · ←/→移动游标 · Shift+←/→平移窗口 · 1–8切换时段 · ? 查看快捷键</p>
        <div class="timeline"><span>${first.date}</span><input class="date-slider" type="range" min="0" max="${maxStart}" step="1" value="${windowStart}" aria-label="日期窗口" ${maxStart ? "" : "disabled"}><span>${last.date}</span></div>
        <div class="controls"><div class="control-heading"><span>显示时段 <span class="visible-count" aria-live="polite"></span></span><div class="control-actions"><button class="btn show-all" type="button">全部显示</button><button class="btn hide-all" type="button">全部隐藏</button></div></div><div class="slot-panel" aria-label="时段筛选"></div></div>
      </section>
      <section class="panel daily-return-panel" aria-label="每日涨跌统计"></section>
      <div class="analysis-grid">
      <section class="panel gap-panel" aria-label="价格缺口">
        <div class="section-heading"><h3>最近5个价格缺口 <span class="badge gap-count"></span></h3><span class="section-note gap-as-of"></span></div>
        <p class="gap-empty" hidden>当前窗口未发现价格缺口。</p>
        <div class="table-scroll gap-table-wrap"><table aria-label="最近价格缺口"><thead><tr><th scope="col">发生时间</th><th scope="col">方向</th><th scope="col">缺口区间 / 元</th><th scope="col">幅度 / 元（%）</th><th scope="col">回补状态</th><th scope="col">操作</th></tr></thead><tbody class="gap-rows"></tbody></table></div>
        <details class="stat-method"><summary>缺口识别口径</summary><p>按原始相邻30分钟K线识别：本根最低价高于前根最高价为向上缺口；本根最高价低于前根最低价为向下缺口。边界相等不计入；已知缺失时段之间不作比较。当前窗口内按发生时间倒序显示最近5个，隐藏时段不影响识别。</p><p>幅度以相邻前根的缺口边界价格为基准。后续最低价触及向上缺口下沿，或最高价触及向下缺口上沿，记为已回补；只进入部分价格区间记为部分回补。状态截至当前窗口末根K线，图中阴影从缺口出现延伸至首次完全回补或窗口末尾。行情为不复权时，除权除息也可能产生价格缺口。</p></details>
      </section>
      <section class="panel" aria-label="时段统计">
        <div class="section-heading"><h3>时段统计</h3><span class="section-note">当前日期窗口内统计 · 汇总随已选时段更新</span></div>
        <div class="selection-stats" aria-live="polite"></div>
        <div class="table-scroll"><table aria-label="各30分钟时段统计"><thead><tr><th scope="col">时段</th><th scope="col">样本数</th><th scope="col">涨 / 跌 / 平</th><th scope="col">上涨占比</th><th scope="col">平均涨跌幅</th><th scope="col">平均振幅</th><th scope="col">平均成交量 / 股</th></tr></thead><tbody class="slot-stats-body"></tbody></table></div>
        <details class="stat-method"><summary>统计口径</summary><p>数据范围为北京时间今年1月1日至今；默认窗口为最近60个交易日，不足60日时显示已有数据，可放大至1个交易日或缩小至年内全部数据。左侧涨跌幅使用年内全部数据，最新收盘固定为最新行情；顶部指标、缺口和时段明细使用当前日期窗口，随平移及缩放更新。隐藏时段不改变顶部指标。</p><p>窗口涨跌幅 =（末根收盘 − 首根开盘）/ 首根开盘；窗口振幅 =（最高价 − 最低价）/ 首根开盘。最大回撤为窗口内收盘价相对此前最高收盘价的最大跌幅，以正值表示。</p><p>时段汇总仅统计当前窗口内已显示K线。上涨 / 下跌 / 平盘分别按收盘价大于 / 小于 / 等于本根开盘价判断；上涨占比 = 上涨根数 / 样本数（含平盘）。平均涨跌幅、平均振幅分别为每根（收 − 开）/ 开、（高 − 低）/ 开的算术平均，不代表策略累计收益。时段标签为K线结束时间。</p></details>
      </section>
      </div>`;

    const dailyReturns = window.createDailyReturns({ root: card.querySelector(".daily-return-panel"), request: requestData,
      key: stock.key, year: YEAR, adjustment: cacheKey.split(":")[1], refresh, esc: escapeHTML });
    const svg = card.querySelector("svg");
    const tip = card.querySelector(".tooltip");
    const plot = card.querySelector(".chart-scroll");
    tip.addEventListener("click", event => {
      if (event.target.closest(".tooltip-close")) { hideChartCursor(); plot.focus({ preventScroll: true }); }
    });
    let dateCursor = null, cursorLine = null, cursorBackground = null, cursorLabel = null, chartGeometry = null;
    let cursorBarIndex = null, cursorKeyboard = false;
    function hideChartCursor(clearKeyboard = true) {
      tip.style.display = "none";
      dateCursor?.setAttribute("display", "none");
      if (clearKeyboard) cursorKeyboard = false;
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
    // Presets keep the rightmost date; wheel zoom keeps the date under the pointer.
    function zoomWindow(days, anchorRatio = 1, share = true) {
      if (share) sharedWindowDays = Math.max(1, Math.round(days));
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
      zoomWindow(DEFAULT_WINDOW_DAYS);
      moveWindow(maxStart);
    }
    for (const button of card.querySelectorAll(".range-preset")) {
      button.addEventListener("click", () => zoomWindow(Number(button.dataset.days)));
    }
    card.querySelector(".zoom-in").addEventListener("click", () => zoomBy(1 / 1.5));
    card.querySelector(".zoom-out").addEventListener("click", () => zoomBy(1.5));
    card.querySelector(".reset-zoom").addEventListener("click", resetZoom);
    slider.addEventListener("input", () => moveWindow(Number(slider.value)));
    card.querySelector(".first-window").addEventListener("click", () => moveWindow(0));
    card.querySelector(".previous-window").addEventListener("click", () => moveWindow(windowStart - 10));
    card.querySelector(".next-window").addEventListener("click", () => moveWindow(windowStart + 10));
    card.querySelector(".latest-window").addEventListener("click", () => moveWindow(maxStart));
    plot.addEventListener("pointerdown", event => {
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
    let wheelPixels = 0, wheelZoomPixels = 0, lastWheelTime = 0;
    plot.addEventListener("wheel", event => {
      if (event.timeStamp - lastWheelTime > 200) { wheelPixels = 0; wheelZoomPixels = 0; }
      lastWheelTime = event.timeStamp;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? plot.clientWidth : 1;
      const horizontal = !event.ctrlKey && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY));
      if (horizontal) {
        const delta = event.shiftKey ? event.deltaY || event.deltaX : event.deltaX;
        if (!maxStart || !delta) return;
        event.preventDefault();
        tip.style.display = "none";
        wheelZoomPixels = 0;
        wheelPixels += delta * unit;
        const dayWidth = Math.max(1, (plot.clientWidth - 78) / windowDays);
        const steps = Math.trunc(wheelPixels / dayWidth);
        if (steps) { wheelPixels -= steps * dayWidth; moveWindow(windowStart + steps); }
      } else if (event.deltaY && dates.length > 1) {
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
      }
    }, { passive: false });
    const toggles = new Map();
    for (const time of TIMES) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "slot-toggle";
      toggle.disabled = !slots.get(time).length;
      const shortcut = String(TIMES.indexOf(time) + 1);
      toggle.innerHTML = `<span class="slot-dot" aria-hidden="true"></span>${time}<kbd class="slot-key" aria-hidden="true">${shortcut}</kbd>`;
      toggle.title = `显示/隐藏 ${time} 时段的 ${slots.get(time).length} 根K线（快捷键 ${shortcut}）`;
      toggle.setAttribute("aria-keyshortcuts", shortcut);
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
    function moveCursor(step) {
      if (!selected.size) { hideChartCursor(); return; }
      if (renderFrame !== null) render();
      const retained = cursorBarIndex === null ? null : bars[cursorBarIndex];
      const anchor = retained && windowDates.includes(retained.date) ? retained : null;
      let index = anchor ? anchor.i + step : step < 0 ? windowBars.at(-1).i : windowBars[0].i;
      while (index >= 0 && index < bars.length && !selected.has(bars[index].time)) index += step;
      if (index < 0 || index >= bars.length) {
        if (anchor && selected.has(anchor.time)) { cursorKeyboard = true; showChartCursor(anchor); }
        return;
      }
      const bar = bars[index], day = dates.indexOf(bar.date);
      cursorKeyboard = true;
      const nextStart = day < windowStart ? day : day >= windowStart + windowDays ? day - windowDays + 1 : windowStart;
      if (nextStart !== windowStart) { cursorBarIndex = index; windowStart = Math.max(0, Math.min(maxStart, nextStart)); render(); }
      else showChartCursor(bar);
      plot.focus({ preventScroll: true });
      plot.scrollIntoView({ block: "nearest" });
    }
    card.handleShortcut = (key, shiftKey = false) => {
      if (key === "ArrowLeft" || key === "ArrowRight") {
        const step = key === "ArrowLeft" ? -1 : 1;
        if (shiftKey) moveWindow(windowStart + step); else moveCursor(step);
      } else if (key === "Escape") {
        if (dateCursor?.getAttribute("display") !== "inline") return false;
        hideChartCursor();
      } else if (/^[1-8]$/.test(key)) {
        toggles.get(TIMES[Number(key) - 1]).click();
      } else if (key === "a" || key === "h") {
        card.querySelector(key === "a" ? ".show-all" : ".hide-all").click();
      } else if (["+", "=", "-", "0"].includes(key)) {
        if (key === "0") resetZoom();
        else zoomBy(key === "-" ? 1.5 : 1 / 1.5);
      } else {
        const positions = { PageUp: windowStart - 10, PageDown: windowStart + 10, Home: 0, End: maxStart };
        if (!Object.hasOwn(positions, key)) return false;
        moveWindow(positions[key]);
      }
      return true;
    };

    function render() {
      viewStates.set(cacheKey, { windowDays, windowStart, anchorStart: dates[windowStart] });
      if (renderFrame !== null) { cancelAnimationFrame(renderFrame); renderFrame = null; }
      tip.style.display = "none";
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
      const rangeText = `${windowDates[0]} — ${windowDates[windowDates.length - 1]} · ${windowDays} 个交易日`;
      card.querySelector(".window-range").textContent = "当前窗口：" + rangeText;
      if (windowChanged) dailyReturns.setWindow(windowDates);
      slider.max = maxStart;
      slider.disabled = maxStart === 0;
      slider.value = windowStart;
      slider.setAttribute("aria-valuetext", rangeText);
      card.querySelector(".zoom-size").textContent = `${windowDays} / ${dates.length} 天`;
      card.querySelector(".zoom-in").disabled = windowDays === 1;
      card.querySelector(".zoom-out").disabled = windowDays === dates.length;
      card.querySelector(".reset-zoom").disabled = sharedWindowDays === DEFAULT_WINDOW_DAYS && windowDays === Math.min(DEFAULT_WINDOW_DAYS, dates.length) && windowStart === maxStart;
      for (const button of card.querySelectorAll(".range-preset")) button.setAttribute("aria-pressed", String(Number(button.dataset.days) === windowDays));
      card.querySelector(".first-window").disabled = windowStart === 0;
      card.querySelector(".previous-window").disabled = windowStart === 0;
      card.querySelector(".next-window").disabled = windowStart === maxStart;
      card.querySelector(".latest-window").disabled = windowStart === maxStart;
      card.querySelector(".metrics-grid").innerHTML =
        metric("窗口涨跌幅", signed(changePct) + "%", "涨跌额 " + signed(change) + " 元", direction(change)) +
        metric("窗口最高 / 元", windowStats.high.toFixed(2), "当前窗口最高价") +
        metric("窗口最低 / 元", windowStats.low.toFixed(2), "当前窗口最低价") +
        metric("窗口振幅", percent((windowStats.high - windowStats.low) / windowFirst.o * 100), "相对窗口首根开盘价") +
        metric("窗口成交量 / 股", fmtVol(windowStats.totalVolume), "日均 " + fmtVol(windowStats.totalVolume / windowDays) + " 股") +
        metric("窗口最大回撤", percent(windowStats.drawdown), "按30分钟收盘价计算");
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
        metric("已选成交量 / 股", fmtVol(summary.totalVolume), "每根平均 " + (summary.avgVolume === null ? "—" : fmtVol(summary.avgVolume)) + " 股", "", "selection-metric");
      card.querySelector(".slot-stats-body").innerHTML = TIMES.map(time => {
        const s = slotStats.get(time);
        return `<tr class="${selected.has(time) ? "" : "excluded"}"><td>${time}<span class="row-state">${s.count ? selected.has(time) ? "已显示" : "已隐藏" : "无数据"}</span></td><td>${s.count}</td><td><span class="up">${s.up}</span> / <span class="down">${s.down}</span> / ${s.flat}</td><td>${percent(s.upRate)}</td><td class="${direction(s.avgReturn)}">${s.avgReturn === null ? "—" : signed(s.avgReturn) + "%"}</td><td>${percent(s.avgAmplitude)}</td><td>${s.avgVolume === null ? "—" : fmtVol(s.avgVolume)}</td></tr>`;
      }).join("");
      drawChart(visible);
      dailyReturns.setSegments(window.dailyReturnStats.splitMarkerIntervals(dates, [...referenceMarkers.keys()]));
    }

    function drawChart(visible) {
      const settingsKey = JSON.stringify(chartSettings);
      if (indicatorKey !== settingsKey) {
        indicatorData = indicators.calculate(bars, chartSettings); indicatorKey = settingsKey;
      }
      const legend = card.querySelector(".indicator-legend");
      legend.hidden = !indicatorData.overlays.length;
      legend.innerHTML = indicatorData.overlays.filter(line => !line.key.startsWith("gmma")).map(line =>
        `<span style="color:${line.color}">${escapeHTML(line.label)}</span>`).join("")
        + (chartSettings.overlays.includes("gmma") ? '<span style="color:#69d5e5">顾比短期 3/5/8/10/12/15</span><span style="color:#efa43b">顾比长期 30/35/40/45/50/60</span>' : "");
      const recordLegend = card.querySelector(".record-legend");
      recordLegend.hidden = !chartSettings.records.enabled || !chartSettings.records.periods.length || !chartSettings.records.types.length;
      recordLegend.innerHTML = '<span>日背景：</span>' + Object.entries(indicators.recordTypes).filter(([type]) => chartSettings.records.types.includes(type)).map(([, value]) =>
        `<span><i style="background:${value.color}"></i>${value.label}</span>`).join("")
        + `<span class="record-depth-note">${chartSettings.records.periods.join(" / ")}日 · 周期越长颜色越深</span>`;
      const standardColor = chartSettings.colorMode === "previousClose";
      card.querySelector(".up-dot").parentElement.lastChild.nodeValue = standardColor ? "高于昨收" : "高于基准";
      card.querySelector(".down-dot").parentElement.lastChild.nodeValue = standardColor ? "低于昨收" : "低于基准";
      card.querySelector(".flat-dot").parentElement.lastChild.nodeValue = "等于基准 / 缺基准";
      card.querySelector(".color-depth-dot").parentElement.title = "按价格相对当前配色基准的幅度连续加深，20%及以上为最深色";
      card.querySelector(".previous-close-dot").parentElement.lastChild.nodeValue = standardColor ? "每日昨收" : "昨收 / 首根基准";
      card.querySelector(".chart-help").textContent = (standardColor ? "每天的黄色虚线为当日昨收" : "首根10:00与昨收比较，其余K线与首根"
        + (chartSettings.colorMode === "firstHigh" ? "最高价" : "最低价") + "比较；首根缺失时后续K线显示灰色")
        + " · 实体和影线按价格相对基准上红下绿，幅度越大颜色越深（20%及以上最深） · 指标使用全部有效30分钟K线，周期单位为根 · 点击定位游标 · ←/→移动游标 · Shift+←/→平移窗口 · 滚轮缩放 · 拖动平移 · 1–8切换时段 · ?查看快捷键";
      let nodeCursor = 0;
      const keep = new Set();
      const W = Math.max(280, Math.round(plot.getBoundingClientRect().width) || 1200), H = W < 600 ? 420 : Math.min(780, Math.max(600, Math.round(W * .42)));
      const PL = 60, PR = 18, PT = 24, PB = 30;
      drawnWidth = W;
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      const priceH = H * .70, volTop = PT + priceH + 30, volH = H - volTop - PB;
      const slot = (W - PL - PR) / windowBars.length, bw = Math.max(.3, slot * .62);
      const firstIndex = windowBars[0].i;
      const baselines = new Map(windowDates.map(day => [day, windowBars[dateBounds.get(day).start - firstIndex].previousClose]));
      const baselinePrices = [...baselines.values()].filter(value => value !== null);
      let priceLow = Math.min(windowStats.low, ...recentGaps.map(gap => gap.lower), ...baselinePrices);
      let priceHigh = Math.max(windowStats.high, ...recentGaps.map(gap => gap.upper), ...baselinePrices);
      for (const line of indicatorData.overlays) for (const bar of windowBars) {
        const value = line.values[bar.i];
        if (Number.isFinite(value)) { priceLow = Math.min(priceLow, value); priceHigh = Math.max(priceHigh, value); }
      }
      const pad = (priceHigh - priceLow) * .06 || priceHigh * .01;
      const lo = priceLow - pad, hi = priceHigh + pad;
      const volumeMax = windowBars.reduce((max, b) => Math.max(max, b.v), 0);
      const py = p => PT + (hi - p) / (hi - lo) * priceH;
      const vy = v => volTop + volH - v / (volumeMax || 1) * volH;
      const x = i => PL + (i - firstIndex + .5) * slot;
      const sub = indicatorData.sub;
      const subValues = sub.lines.flatMap(line => windowBars.map(bar => line.values[bar.i])).filter(Number.isFinite);
      if (sub.histogram) subValues.push(...windowBars.map(bar => sub.histogram[bar.i]).filter(Number.isFinite));
      const subLow = sub.bounds?.[0] ?? Math.min(0, ...subValues, ...sub.references);
      const subHigh = sub.bounds?.[1] ?? Math.max(1e-6, ...subValues, ...sub.references);
      const subPad = sub.bounds ? 0 : (subHigh - subLow) * .08;
      const sy = value => volTop + volH - (value - subLow + subPad) / (subHigh - subLow + 2 * subPad) * volH;
      const subFormat = value => sub.id === "obv" ? (value < 0 ? "−" : "") + fmtVol(Math.abs(value)) : value.toFixed(2);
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
      const recordGroup = el("g", { "pointer-events": "none", "aria-label": "完整交易日新高新低与量能背景" }, undefined, "record:group");
      const recordEntries = Object.entries(indicators.recordTypes), laneHeight = priceH / recordEntries.length;
      for (const day of windowDates) {
        const triggers = indicatorData.records.get(day);
        if (!triggers) continue;
        const bound = dateBounds.get(day), left = PL + (bound.start - firstIndex) * slot, width = (bound.end - bound.start) * slot;
        recordEntries.forEach(([type, value], lane) => {
          const periods = triggers[type];
          if (!periods?.length) return;
          const period = periods.at(-1), top = PT + lane * laneHeight;
          el("rect", { x: left, y: top, width, height: laneHeight, fill: value.color, "fill-opacity": indicators.recordOpacities[period],
            "data-record-day": day, "data-record-type": type, "data-record-period": period }, undefined, "record:bg:" + day + ":" + type, recordGroup);
          if (width >= 65) el("text", { x: left + 4, y: top + 13, fill: value.color, "fill-opacity": .8, "font-size": 10 },
            value.label + " " + period + "日", "record:label:" + day + ":" + type, recordGroup);
        });
      }
      for (let g = 0; g <= 4; g++) {
        const price = lo + (hi - lo) * g / 4, y = py(price);
        el("line", { x1: PL, y1: y, x2: W - PR, y2: y, class: "grid-line" });
        el("text", { x: PL - 10, y: y + 3, "text-anchor": "end", class: "axis-text" }, price.toFixed(2));
      }
      el("text", { x: PL, y: 12, class: "axis-text" }, "价格 / 元");
      svg.setAttribute("aria-label", stock.name + "30分钟K线与" + sub.name);
      el("text", { x: PL, y: volTop - 9, class: "axis-text", "data-sub-indicator": sub.id }, sub.id === "volume"
        ? "成交量 / 股（阳线空心 · 阴线实心）" : sub.name + ({ obv: " / 股", atr: " / 元", bias: " / %" }[sub.id] || "")
          + " · " + sub.lines.map(line => line.label).join(" / "));
      if (sub.id === "volume") el("text", { x: PL - 10, y: volTop + 8, "text-anchor": "end", class: "axis-text" }, fmtVol(volumeMax));
      else {
        for (const value of [subHigh, (subHigh + subLow) / 2, subLow]) {
          el("text", { x: PL - 10, y: sy(value) + 3, "text-anchor": "end", class: "axis-text" }, subFormat(value));
        }
        for (const value of sub.references) el("line", { x1: PL, x2: W - PR, y1: sy(value), y2: sy(value),
          class: "grid-line", "stroke-dasharray": "3,4" }, undefined, "decoration:sub-reference:" + value);
      }
      el("line", { x1: PL, y1: volTop, x2: W - PR, y2: volTop, class: "grid-line" });
      const dateStep = Math.max(1, Math.ceil(windowDates.length / Math.max(2, Math.floor((W - PL - PR) / 80))));
      windowDates.forEach((date, di) => {
        const gx = PL + (dateBounds.get(date).start - firstIndex) * slot;
        el("line", { x1: gx, y1: PT, x2: gx, y2: H - PB, class: "grid-line", "stroke-dasharray": "2,5" });
        if (di % dateStep === 0) el("text", { x: gx + 2, y: H - 10, class: "axis-text" }, date.slice(5));
      });
      // Bands use full OHLC data, so toggling candles cannot invent or erase gaps.
      for (const gap of recentGaps) {
        const color = `var(--gap-${gap.direction})`;
        const gx = Math.max(PL, x(gap.i) - slot / 2);
        const right = Math.min(W - PR, x(gap.filledAt?.i ?? windowBars[windowBars.length - 1].i) + slot / 2);
        const top = py(gap.upper), bottom = py(gap.lower);
        const active = gap.i === activeGapId;
        el("rect", { x: gx, y: top, width: Math.max(1, right - gx), height: Math.max(1, bottom - top), fill: color, "fill-opacity": active ? .25 : gap.status === "filled" ? .06 : .12, stroke: color, "stroke-opacity": active ? 1 : .6, "stroke-width": active ? 2 : 1, "stroke-dasharray": "4,3", "pointer-events": "none", "data-gap-band": gap.i });
        el("text", { x: Math.min(W - PR - 20, gx + 4), y: Math.max(PT + 11, top - 4), fill: color, "font-size": 10, "font-weight": active ? 700 : 500, "pointer-events": "none" }, "#" + gap.rank);
      }
      for (const day of windowDates) {
        const marker = referenceMarkers.get(day);
        if (!marker) continue;
        const source = markerColorSource(marker);
        const gx = x(dateBounds.get(day).start);
        const line = el("line", { x1: gx, x2: gx, y1: PT, y2: H - PB, stroke: markerSourceColor(source),
          "stroke-width": 1.5, "stroke-dasharray": "6,4", "pointer-events": "none", "data-reference-marker-date": day }, undefined, "decoration:reference-marker:" + day);
        el("title", {}, day + " · " + marker.sources.map(markerSourceText).join("；") + " · " + markerColorBasis(source), "reference-marker-title:" + day, line);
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
          "pointer-events": "none" }, "昨收 " + baseline.toFixed(2), "decoration:previous-close-label:" + day);
      }
      const references = new Map(windowBars.map(bar => [bar.date + ":" + indicatorData.references[bar.i].kind,
        { day: bar.date, ...indicatorData.references[bar.i] }]));
      for (const [paintKey, reference] of references) {
        const { day, value: baseline, kind } = reference;
        if (baseline === null) { paints.set(paintKey, "#91a1b8"); continue; }
        if (kind !== "previousClose") {
          const bound = dateBounds.get(day), left = x(bound.start) + slot / 2, right = PL + (bound.end - firstIndex) * slot;
          const line = el("line", { x1: left, x2: right, y1: py(baseline), y2: py(baseline), stroke: "#69d5e5",
            "stroke-width": 1, "stroke-dasharray": "2,3", "pointer-events": "none", "data-first-bar-reference-day": day,
            "data-first-bar-reference-value": baseline }, undefined, "decoration:first-reference:" + day);
          el("title", {}, reference.label + " " + baseline.toFixed(2), "first-reference-title:" + day, line);
        }
        const id = "previous-close-" + cacheKey.replaceAll(":", "-") + "-" + day + (kind === "previousClose" ? "" : "-" + kind);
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
        const color = baseline === null || b.c === baseline ? "#91a1b8" : returnColor((b.c / baseline - 1) * 100);
        const cx = x(b.i), y1 = py(Math.max(b.o, b.c)), y2 = py(Math.min(b.o, b.c));
        const paint = paints.get(b.date + ":" + reference.kind);
        el("line", { x1: cx, y1: py(b.h), x2: cx, y2: py(b.l),
          stroke: b.h === b.l && b.h === baseline ? "#91a1b8" : paint,
          "stroke-width": 1, display, "data-candle-wick-index": b.i }, undefined, "wick:" + b.i);
        el("rect", { x: cx - bw / 2, y: y1, width: bw, height: Math.max(1, y2 - y1),
          fill: b.o === b.c && b.c === baseline ? "#91a1b8" : paint, display, "data-candle-body-index": b.i,
          "data-color-reference-value": baseline ?? "", "data-color-reference-kind": reference.kind }, undefined, "body:" + b.i);
        const hollowVolume = b.c > b.o;
        if (sub.id === "volume") el("rect", { x: cx - bw / 2, y: vy(b.v), width: bw, height: volTop + volH - vy(b.v),
          fill: hollowVolume ? "none" : color, stroke: hollowVolume && b.v > 0 ? color : "none", "stroke-width": 1,
          opacity: .6, display, "data-volume-bar-index": b.i, "data-volume-direction": direction(b.c - b.o) }, undefined, "volume:" + b.i);
        el("rect", { x: PL + (b.i - firstIndex) * slot, y: PT, width: slot, height: H - PB - PT, fill: "transparent", display,
          "data-bar-index": b.i, "data-date": b.date, "data-time": b.time }, undefined, "hit:" + b.i);
      }
      function linePath(values, project) {
        let path = "", connected = false;
        for (const bar of windowBars) {
          const value = values[bar.i];
          if (!Number.isFinite(value)) { connected = false; continue; }
          path += (connected ? "L" : "M") + x(bar.i).toFixed(2) + "," + project(value).toFixed(2);
          connected = true;
        }
        return path;
      }
      for (const line of indicatorData.overlays) el("path", { d: linePath(line.values, py), fill: "none", stroke: line.color,
        "stroke-width": line.key.startsWith("gmma") ? 1 : 1.4, "stroke-opacity": line.key.startsWith("gmma") ? .7 : .95,
        "pointer-events": "none", "data-main-indicator": line.key }, undefined, "overlay:" + line.key);
      if (sub.histogram) for (const bar of windowBars) {
        const value = sub.histogram[bar.i];
        if (!Number.isFinite(value)) continue;
        el("rect", { x: x(bar.i) - bw / 2, y: Math.min(sy(value), sy(0)), width: bw, height: Math.max(.5, Math.abs(sy(value) - sy(0))),
          fill: value >= 0 ? "var(--up)" : "var(--down)", "pointer-events": "none", "data-sub-histogram-index": bar.i }, undefined, "sub-histogram:" + bar.i);
      }
      for (const line of sub.lines) el("path", { d: linePath(line.values, sy), fill: "none", stroke: line.color,
        "stroke-width": 1.3, "pointer-events": "none", "data-sub-series": line.key }, undefined, "sub-line:" + line.key);
      if (sub.id !== "volume" && !subValues.length) el("text", { x: (PL + W - PR) / 2, y: volTop + volH / 2,
        "text-anchor": "middle", class: "axis-text", "data-sub-empty": sub.id }, sub.name + " · 样本不足，等待更多有效K线");
      if (!visible.length) el("text", { x: W / 2, y: PT + priceH / 2, "text-anchor": "middle", class: "axis-text" }, "所有K线已隐藏，请选择时段或点击“全部显示”");
      dateCursor = el("g", { class: "chart-date-cursor", display: "none", "pointer-events": "none" }, undefined, "cursor:group");
      cursorLine = el("line", { class: "chart-date-cursor-line", y1: PT, y2: H - PB }, undefined, "cursor:line", dateCursor);
      cursorBackground = el("rect", { class: "chart-date-cursor-background", y: H - PB + 3, width: 128, height: 24, rx: 4 }, undefined, "cursor:background", dateCursor);
      cursorLabel = el("text", { class: "chart-date-cursor-label", y: H - PB + 19, "text-anchor": "middle" }, undefined, "cursor:label", dateCursor);
      hideChartCursor(false);
      for (const [key, node] of chartNodes) if (!keep.has(key)) { node.remove(); chartNodes.delete(key); }
      // Keep gap annotations behind candles when a growing window adds nodes.
      const order = [...chartNodes].filter(([key]) => key.startsWith("decoration:"));
      for (let i = order.length - 1; i >= 0; i--) svg.insertBefore(order[i][1], svg.firstChild);
      svg.insertBefore(recordGroup, svg.firstChild);
      svg.appendChild(dateCursor);
      if (cursorKeyboard) showChartCursor(bars[cursorBarIndex]);
    }
    svg.addEventListener("mousemove", event => {
      if (drag?.active || !chartGeometry) { hideChartCursor(); return; }
      if (cursorKeyboard) return;
      const hit = event.target.closest("[data-bar-index]");
      const svgRect = svg.getBoundingClientRect();
      const pointerX = (event.clientX - svgRect.left) / svgRect.width * chartGeometry.width;
      const pointerY = (event.clientY - svgRect.top) / svgRect.height * chartGeometry.height;
      const inside = pointerX >= chartGeometry.left && pointerX < chartGeometry.right
        && pointerY >= chartGeometry.top && pointerY <= chartGeometry.bottom;
      const bar = hit ? bars[Number(hit.dataset.barIndex)] : inside
        ? windowBars[Math.floor((pointerX - chartGeometry.left) / chartGeometry.slot)] : null;
      showChartCursor(bar, event);
    });
    function showChartCursor(bar, point) {
      if (!bar || !selected.has(bar.time) || !chartGeometry || bar.i < windowBars[0].i || bar.i > windowBars.at(-1).i) { hideChartCursor(); return; }
      const resetTooltipScroll = cursorBarIndex !== bar.i || tip.style.display === "none";
      cursorBarIndex = bar.i;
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
      const yesterday = bar.previousClose === null ? "昨收缺失" : `昨收 ${bar.previousClose.toFixed(2)}（${bar.previousCloseDate}）<br><span class="${direction(bar.c - bar.previousClose)}">较昨收 ${signed((bar.c - bar.previousClose) / bar.previousClose * 100)}%</span>`;
      const colorReference = indicatorData.references[bar.i];
      const colorBasis = chartSettings.colorMode === "previousClose" ? "" : "<br>配色基准：" + colorReference.label
        + (colorReference.value === null ? "缺失（灰色）" : " " + colorReference.value.toFixed(2) + " · 较基准 " + signed((bar.c / colorReference.value - 1) * 100) + "%");
      const indicatorRows = [];
      for (const kind of chartSettings.overlays) {
        const lines = indicatorData.overlays.filter(line => line.key.startsWith(kind));
        if (kind === "gmma") {
          const bands = ["gmmaShort", "gmmaLong"].map(prefix => {
            const values = lines.filter(line => line.key.startsWith(prefix)).map(line => line.values[bar.i]).filter(Number.isFinite);
            return values.length ? Math.min(...values).toFixed(2) + "—" + Math.max(...values).toFixed(2) : "—";
          });
          indicatorRows.push("顾比短期 " + bands[0] + " · 长期 " + bands[1]);
        } else indicatorRows.push(lines.map(line => line.label + " " + (Number.isFinite(line.values[bar.i]) ? line.values[bar.i].toFixed(2) : "—")).join(" · "));
      }
      if (indicatorData.sub.id !== "volume") {
        const subValues = indicatorData.sub.lines.map(line => line.label + " " + (Number.isFinite(line.values[bar.i]) ? line.values[bar.i].toFixed(2) : "—"));
        if (indicatorData.sub.histogram) subValues.push("MACD " + (Number.isFinite(indicatorData.sub.histogram[bar.i]) ? indicatorData.sub.histogram[bar.i].toFixed(2) : "—"));
        indicatorRows.push(subValues.join(" · "));
      }
      const indicatorTip = indicatorRows.map(row => "<br><span class=\"indicator-tip\">" + escapeHTML(row) + "</span>").join("");
      const marker = referenceMarkers.get(bar.date);
      const reference = marker ? "<br><span class=\"reference-marker-tip\">竖线："
        + marker.sources.map(source => `<span style="color:${markerSourceColor(source)}">${escapeHTML(markerSourceText(source))}</span>`).join("<br>")
        + "<br>" + escapeHTML(markerColorBasis(markerColorSource(marker))) + "</span>" : "";
      const records = indicatorData.records.get(bar.date);
      const recordTip = records ? "<br>日背景（完整日）：" + Object.entries(indicators.recordTypes).filter(([type]) => records[type]?.length).map(([type, value]) =>
        `<span style="color:${value.color}">${value.label}（${records[type].join(" / ")}日）</span>`).join(" · ") : "";
      const closeButton = cursorKeyboard ? '<button class="btn tooltip-close" type="button" aria-label="关闭K线游标" title="关闭游标（Esc）">×</button>' : "";
      tip.innerHTML = `<div class="tooltip-heading"><b>${bar.date} ${bar.time} · 30分钟</b>${closeButton}</div><div class="tooltip-content">开 ${bar.o.toFixed(2)}　高 ${bar.h.toFixed(2)}<br>低 ${bar.l.toFixed(2)}　收 ${bar.c.toFixed(2)}<br>${yesterday}${colorBasis}<br>本根涨跌 ${signed((bar.c - bar.o) / bar.o * 100)}%　量 ${fmtVol(bar.v)} 股${indicatorTip}${recordTip}${reference}</div>`;
      if (resetTooltipScroll) tip.scrollTop = 0;
      tip.dataset.pinned = String(cursorKeyboard);
      tip.tabIndex = cursorKeyboard ? 0 : -1;
      tip.style.display = "block";
      const rect = card.querySelector(".chart-wrap").getBoundingClientRect();
      const svgRect = svg.getBoundingClientRect();
      const clientX = point?.clientX ?? svgRect.left + cursorX / chartGeometry.width * svgRect.width;
      const clientY = point?.clientY ?? svgRect.top + 48;
      tip.style.left = Math.max(0, Math.min(clientX - rect.left + 14, rect.width - tip.offsetWidth)) + "px";
      tip.style.top = Math.max(0, Math.min(clientY - rect.top - 10, rect.height - tip.offsetHeight)) + "px";
    }
    svg.addEventListener("mouseleave", () => { if (!cursorKeyboard) hideChartCursor(); });
    svg.addEventListener("click", event => {
      const hit = event.target.closest("[data-bar-index]");
      if (hit && !drag?.active) {
        cursorKeyboard = true; showChartCursor(bars[Number(hit.dataset.barIndex)], event);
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
    card.captureState = () => ({ windowDays: sharedWindowDays, anchorStart: dates[windowStart], dailyComparison: dailyReturns.getComparison() });
    card.pause = () => { hideChartCursor(); dailyReturns.pause(); };
    card.syncVisibility = () => { zoomWindow(sharedWindowDays, 1, false); dailyReturns.resume(); scheduleRender(); };
    card.syncReferenceMarkers = scheduleRender;
    card.dispose = () => { dailyReturns.dispose(); resizeObserver.disconnect(); if (renderFrame !== null) cancelAnimationFrame(renderFrame); };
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
    stockList.innerHTML = '<p class="nav-message">正在加载股票列表…</p>';
    try {
      const catalog = await requestData("/api/stocks");
      if (!Array.isArray(catalog.stocks) || !catalog.stocks.every(s => /^\d{6}$/.test(s.key) && typeof s.name === "string" && typeof s.code === "string" && ["sh", "sz", "bj"].includes(s.exchange))) throw new Error("股票目录格式无效。");
      stocks = catalog.stocks;
      if (!stocks.length) throw new Error("通达信目录暂无 A 股，请更新通达信股票列表。");
      for (const view of views.values()) view.dispose?.();
      views.clear();
      search.disabled = false;
      loadGroups();
      document.getElementById("market-counts").textContent = `沪 ${catalog.meta?.counts?.sh ?? "—"} · 深 ${catalog.meta?.counts?.sz ?? "—"} · 北 ${catalog.meta?.counts?.bj ?? "—"}`;
      const initial = stocks.some(s => s.key === activeKey) ? activeKey : stocks.some(s => s.key === "002407") ? "002407" : stocks[0].key;
      page = Math.max(0, Math.floor(filteredStocks().findIndex(s => s.key === initial) / PAGE_SIZE));
      await selectStock(initial, false, false);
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
      groupSearch.value = "";
      for (const tab of document.querySelectorAll("[data-category]")) tab.setAttribute("aria-pressed", String(tab === button));
      renderGroupControls();
      filterNavigation();
    });
  }
  groupSearch.addEventListener("input", renderGroupControls);
  groupSelect.addEventListener("change", () => { groupSelections.set(category, groupSelect.value); renderGroupControls(); filterNavigation(); });
  document.getElementById("reload-groups").addEventListener("click", loadGroups);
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
    adjustment = adjustmentSelect.value;
    renderNavigation();
    if (activeKey) selectStock(activeKey);
  });
  document.getElementById("refresh-stock").addEventListener("click", () => { if (activeKey) selectStock(activeKey, true); });
  document.getElementById("show-shortcuts").addEventListener("click", () => shortcutHelp.showModal());
  document.getElementById("stats-shortcuts").addEventListener("click", () => shortcutHelp.showModal());
  for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => showView(button.dataset.view));
  document.getElementById("close-shortcuts").addEventListener("click", () => shortcutHelp.close());
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (shortcutHelp.open || !shortcutsEnabled.checked) return;
    // Preserve typing, IME confirmation, native select navigation and range controls.
    const target = event.target;
    if (target === search && !event.shiftKey) {
      if (event.key === "Enter" && !event.repeat) {
        const first = filteredStocks()[0];
        if (first) {
          event.preventDefault();
          search.blur();
          selectFromKeyboard(first, 0);
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        search.value = "";
        filterNavigation();
        search.blur();
        app.querySelector(".chart-scroll")?.focus({ preventScroll: true });
      }
      return;
    }
    if (activeView === "statistics" && event.key === "Escape" && !event.shiftKey && marketStatistics.exitEditor(target)) {
      event.preventDefault();
      return;
    }
    if (target instanceof Element && (target.closest("input, textarea, select, [role='textbox'], [role='combobox']") || target.isContentEditable)) return;
    if (event.shiftKey && !["?", "+"].includes(event.key) && !(activeView === "chart" && ["ArrowLeft", "ArrowRight"].includes(event.key))) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.repeat && (["ArrowUp", "ArrowDown", "/", "?", "r", "a", "h", ..."12345678"].includes(key) ||
        (activeView === "statistics" && ["b", "c", "x", "g", "[", "]"].includes(key)))) {
      event.preventDefault();
      return;
    }
    if (key === "?") {
      event.preventDefault();
      shortcutHelp.showModal();
    } else if (activeView === "statistics") {
      if (marketStatistics.shortcut(key)) event.preventDefault();
    } else if (key === "/" && !search.disabled) {
      event.preventDefault();
      search.focus();
      search.select();
    } else if ((key === "ArrowUp" || key === "ArrowDown") && stocks.length) {
      event.preventDefault();
      stepStock(key === "ArrowUp" ? -1 : 1);
    } else if (app.getAttribute("aria-busy") !== "true") {
      if (key === "r" && activeKey) {
        event.preventDefault();
        selectStock(activeKey, true);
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
  marketStatistics = window.createMarketStatistics({
    root: document.getElementById("market-statistics"), request: requestData,
    getScope: () => ({ codes: filteredStocks().map(s => s.key), label: CATEGORY_NAMES[category] + (currentGroup() ? " / " + currentGroup().name : "") + (market === "all" ? "" : " / " + ({ sh: "沪市", sz: "深市", bj: "北市" })[market]) + (search.value.trim() ? " / 搜索“" + search.value.trim() + "”" : "") }),
    openStock: key => selectStock(key), escapeHTML, year: YEAR, today: TODAY
  });
  const chartMarkers = window.createChartMarkers({ root: document.getElementById("chart-reference-markers"), request: requestData, year: YEAR, esc: escapeHTML,
    onChange(markers) { referenceMarkers = new Map(markers.map(marker => [marker.date, marker])); app.querySelector(".stock-view")?.syncReferenceMarkers?.(); } });
  const chartSettingsRoot = document.getElementById("chart-indicators");
  const mainLabels = { none: "纯K线", sma: "MA", ema: "EMA", wma: "WMA", gmma: "顾比均线", regression: "线性回归", boll: "布林带" };
  const subLabels = { volume: "成交量", macd: "MACD", kdj: "KDJ", rsi: "RSI", cci: "CCI", wr: "W&R", obv: "OBV", atr: "ATR", bias: "BIAS" };
  chartSettingsRoot.innerHTML = `<div class="section-heading"><h3>图表指标与配色</h3><button class="text-button indicator-reset" type="button" title="恢复默认指标、周期、K线配色和日背景">恢复默认</button></div><div class="chart-settings-body">
    <div class="candle-color-toolbar"><div class="candle-color-buttons" role="group" aria-label="K线配色切换"><strong>K线配色</strong>${Object.entries({ previousClose: "昨日收盘", firstHigh: "首根最高价", firstLow: "首根最低价" }).map(([mode, label]) =>
      `<button class="btn candle-color-button" type="button" data-color-mode="${mode}" aria-pressed="${chartSettings.colorMode === mode}" title="${escapeHTML(indicators.colorNames[mode])}">${label}</button>`).join("")}</div><p class="candle-color-rule section-note" aria-live="polite"></p></div>
    <fieldset><legend>主图指标</legend><div class="indicator-options" role="group" aria-label="主图指标">${Object.entries(mainLabels).map(([key, label]) =>
      `<button class="btn main-indicator-button" type="button" data-main-mode="${key}" aria-pressed="false" title="${escapeHTML(indicators.overlayNames[key] || "纯K线（无叠加）")}">${label}</button>`).join("")}</div><p class="main-indicator-custom section-note" aria-live="polite" hidden></p></fieldset>
    <fieldset><legend>副图指标</legend><div class="indicator-options" role="group" aria-label="副图指标">${Object.entries(subLabels).map(([key, label]) =>
      `<button class="btn sub-indicator-button" type="button" data-sub-mode="${key}" aria-pressed="false" title="${escapeHTML(indicators.subNames[key])}">${label}</button>`).join("")}</div></fieldset>
    <details class="indicator-advanced"><summary>多指标叠加与周期设置</summary><div class="indicator-advanced-body"><fieldset><legend>主图叠加（可多选）</legend>${Object.entries(indicators.overlayNames).map(([key, label]) =>
      `<label><input type="checkbox" class="chart-overlay" data-overlay="${key}">${label}</label>`).join("")}</fieldset>
    <p class="section-note">周期按30分钟K线根数填写；MA、EMA、WMA共用均线周期。</p><div class="indicator-parameters"><label>均线周期<input class="indicator-periods" type="text" aria-label="均线周期" placeholder="5,10,20,60"></label>
      <label>回归周期<input class="indicator-regression-period" type="number" min="2" max="250" step="1" aria-label="线性回归周期"></label>
      <button class="btn indicator-apply" type="button">应用周期参数</button></div></div></details>
    <details class="record-settings"><summary>新高新低与量能背景</summary><div class="record-settings-body">
      <label><input class="record-enabled" type="checkbox">显示日背景</label>
      <fieldset><legend>标识类型</legend>${Object.entries(indicators.recordTypes).map(([type, value]) =>
        `<label><input class="record-type" type="checkbox" data-record-type="${type}"><i style="background:${value.color}" aria-hidden="true"></i>${value.label}</label>`).join("")}</fieldset>
      <fieldset><legend>比较周期（交易日）</legend>${Object.keys(indicators.recordOpacities).map(period =>
        `<label><input class="record-period" type="checkbox" data-record-period="${period}">${period}日</label>`).join("")}</fieldset>
      <p class="section-note">与此前完整交易日比较最高价、最低价及日成交量；严格突破才标记。周期越长底色越深，同日多信号分区显示。满8根K线的完整日才参与，样本不足不标记。</p>
    </div></details>
    <p class="indicator-status section-note" role="status"></p>
    <details class="section-note"><summary>指标口径与配色说明</summary><p>指标使用年内全部有效30分钟K线，周期单位为根，不随缩放或时段显隐重新计算。样本不足时留空；MA/EMA/WMA周期最多8条，范围1—250；顾比短期3/5/8/10/12/15、长期30/35/40/45/50/60；布林带20根、2倍总体标准差。EMA以首个完整周期的均值初始化，回归线显示滚动窗口回归终点。ATR显示14根真实波幅均值，BIAS显示6/12/24根乖离率。</p><p>新增配色以当日10:00首根为准。首根与昨收比较，后续与首根最高价或最低价比较；缺少基准时灰色，不用后续K线替代首根。实体和影线可在基准处红绿分色，成交量颜色使用收盘相对同一基准，空心/实心仍由本根开收决定。</p></details>
    </div>`;
  function renderChartSettings(syncParameters = true) {
    for (const input of chartSettingsRoot.querySelectorAll(".chart-overlay")) input.checked = chartSettings.overlays.includes(input.dataset.overlay);
    chartSettingsRoot.querySelector(".record-enabled").checked = chartSettings.records.enabled;
    for (const input of chartSettingsRoot.querySelectorAll(".record-type")) input.checked = chartSettings.records.types.includes(input.dataset.recordType);
    for (const input of chartSettingsRoot.querySelectorAll(".record-period")) input.checked = chartSettings.records.periods.includes(Number(input.dataset.recordPeriod));
    if (syncParameters) {
      chartSettingsRoot.querySelector(".indicator-periods").value = chartSettings.periods.join(",");
      chartSettingsRoot.querySelector(".indicator-regression-period").value = chartSettings.regressionPeriod;
    }
    const mainMode = !chartSettings.overlays.length ? "none" : chartSettings.overlays.length === 1 ? chartSettings.overlays[0] : "custom";
    for (const button of chartSettingsRoot.querySelectorAll(".main-indicator-button")) button.setAttribute("aria-pressed", String(button.dataset.mainMode === mainMode));
    for (const button of chartSettingsRoot.querySelectorAll(".sub-indicator-button")) button.setAttribute("aria-pressed", String(button.dataset.subMode === chartSettings.subIndicator));
    const custom = chartSettingsRoot.querySelector(".main-indicator-custom");
    custom.hidden = mainMode !== "custom";
    custom.textContent = mainMode === "custom" ? "叠加：" + chartSettings.overlays.map(key => mainLabels[key]).join(" + ") : "";
    for (const button of chartSettingsRoot.querySelectorAll(".candle-color-button")) button.setAttribute("aria-pressed", String(button.dataset.colorMode === chartSettings.colorMode));
    chartSettingsRoot.querySelector(".candle-color-rule").textContent = indicators.colorNames[chartSettings.colorMode];
    for (const group of chartSettingsRoot.querySelectorAll(".indicator-options, .candle-color-buttons")) {
      const buttons = [...group.querySelectorAll("button")], active = buttons.find(button => button.getAttribute("aria-pressed") === "true") || buttons[0];
      for (const button of buttons) button.tabIndex = button === active ? 0 : -1;
    }
  }
  function applyChartSettings(value, syncParameters = false) {
    const status = chartSettingsRoot.querySelector(".indicator-status");
    try {
      const next = indicators.normalizeSettings(value);
      chartSettings = next;
      try { localStorage.setItem(INDICATORS_KEY, JSON.stringify(next)); status.textContent = "图表设置已保存"; }
      catch { status.textContent = "浏览器无法保存，图表设置仅在本次打开页面内保留。"; }
      renderChartSettings(syncParameters); app.querySelector(".stock-view")?.syncReferenceMarkers?.();
    } catch (error) { status.textContent = error.message; }
  }
  chartSettingsRoot.addEventListener("change", event => {
    if (event.target.matches(".chart-overlay")) applyChartSettings({ ...chartSettings,
      overlays: [...chartSettingsRoot.querySelectorAll(".chart-overlay:checked")].map(input => input.dataset.overlay) });
    if (event.target.matches(".record-enabled, .record-type, .record-period")) applyChartSettings({ ...chartSettings, records: {
      enabled: chartSettingsRoot.querySelector(".record-enabled").checked,
      types: [...chartSettingsRoot.querySelectorAll(".record-type:checked")].map(input => input.dataset.recordType),
      periods: [...chartSettingsRoot.querySelectorAll(".record-period:checked")].map(input => Number(input.dataset.recordPeriod)) } });
  });
  chartSettingsRoot.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button?.dataset.colorMode) applyChartSettings({ ...chartSettings, colorMode: button.dataset.colorMode });
    if (button?.dataset.mainMode) applyChartSettings({ ...chartSettings, overlays: button.dataset.mainMode === "none" ? [] : [button.dataset.mainMode] });
    if (button?.dataset.subMode) applyChartSettings({ ...chartSettings, subIndicator: button.dataset.subMode });
  });
  for (const group of chartSettingsRoot.querySelectorAll(".indicator-options, .candle-color-buttons")) group.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
    const buttons = [...group.querySelectorAll("button")], current = buttons.indexOf(event.target.closest("button"));
    if (current < 0) return;
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };
    const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : Object.hasOwn(steps, event.key) ? (current + steps[event.key] + buttons.length) % buttons.length : null;
    if (index === null) return;
    event.preventDefault(); buttons[index].click(); buttons[index].focus({ preventScroll: true });
  });
  chartSettingsRoot.querySelector(".indicator-reset").addEventListener("click", () => applyChartSettings(indicators.defaults(), true));
  chartSettingsRoot.querySelector(".indicator-apply").addEventListener("click", () => applyChartSettings({ ...chartSettings,
    periods: chartSettingsRoot.querySelector(".indicator-periods").value.trim().split(/[,，、\s]+/).filter(Boolean).map(Number),
    regressionPeriod: chartSettingsRoot.querySelector(".indicator-regression-period").valueAsNumber }, true));
  renderChartSettings();
  let preparedScheme = null;
  window.createResearchTools({ root: document.getElementById("research-tools"), year: YEAR,
    capture() {
      if (loading || !activeKey || app.getAttribute("aria-busy") === "true") throw new Error("请等待当前行情加载后保存方案。");
      return { view: activeView, stock: activeKey, adjustment,
        filters: { category, market, search: search.value, groups: Object.fromEntries(groupSelections) },
        chart: { ...views.get(activeKey + ":" + adjustment)?.captureState?.(), selectedTimes: [...selected], indicators: indicators.normalizeSettings(chartSettings) },
        referenceMarkers: chartMarkers.getSettings(), dailyThresholds: window.dailyReturnStats.getSettings(), statistics: marketStatistics.captureState(activeView === "statistics") };
    },
    async validate(value) {
      if (!value || !["chart", "statistics"].includes(value.view) || !["qfq", "hfq", "none"].includes(value.adjustment)
        || !value.filters || !Object.hasOwn(CATEGORY_NAMES, value.filters.category) || !["all", "sh", "sz", "bj"].includes(value.filters.market)
        || typeof value.filters.search !== "string" || !value.filters.groups || typeof value.filters.groups !== "object") throw new Error("方案筛选设置无效。");
      const [catalog, categories] = await Promise.all([requestData("/api/stocks"), requestData("/api/groups")]);
      if (!catalog.stocks.some(stock => stock.key === value.stock)) throw new Error("方案中的股票已不存在，请修改方案。");
      for (const [kind, id] of Object.entries(value.filters.groups)) {
        if (!["industry", "concept", "board", "style"].includes(kind) || typeof id !== "string"
          || (id && !categories.groups?.[kind]?.some(group => group.id === id))) throw new Error("方案中的分类已不存在，请修改方案。");
      }
      if (!Array.isArray(value.chart?.selectedTimes) || value.chart.selectedTimes.some(time => !TIMES.includes(time))
        || (value.chart.windowDays !== undefined && (!Number.isInteger(value.chart.windowDays) || value.chart.windowDays < 1))
        || (value.chart.anchorStart && (!/^\d{4}-\d{2}-\d{2}$/.test(value.chart.anchorStart) || !value.chart.anchorStart.startsWith(YEAR + "-")
          || value.chart.anchorStart > TODAY || !Number.isFinite(Date.parse(value.chart.anchorStart))
          || new Date(value.chart.anchorStart + "T00:00:00Z").toISOString().slice(0,10) !== value.chart.anchorStart))) throw new Error("方案图表设置无效。");
      if (["up", "down"].some(key => typeof value.dailyThresholds?.[key] !== "number" || !Number.isFinite(value.dailyThresholds[key]) || value.dailyThresholds[key] < 0)) throw new Error("方案每日阈值无效。");
      if (value.referenceMarkers !== undefined) chartMarkers.validateSettings(value.referenceMarkers);
      if (value.chart.indicators !== undefined) indicators.normalizeSettings(value.chart.indicators);
      if (value.chart.dailyComparison && ["a", "b"].some(key => typeof value.chart.dailyComparison[key] !== "string")) throw new Error("方案每日对比区间无效。");
      await marketStatistics.validateState(value.statistics);
      preparedScheme = { catalog, categories };
    },
    async restore(value) {
      selectionVersion++; selectionRequest?.abort();
      for (const view of views.values()) view.dispose?.(); views.clear(); summaries.clear();
      stocks = preparedScheme.catalog.stocks; groupsVersion++;
      const valid = new Set(stocks.map(stock => stock.key));
      groups = Object.fromEntries(["industry", "concept", "board", "style"].map(kind => [kind, preparedScheme.categories.groups[kind].map(group => ({ ...group, section: group.section || CATEGORY_NAMES[kind], members: new Set(group.codes.filter(code => valid.has(code))) }))]));
      groupsState = "ready"; groupWarnings = preparedScheme.categories.meta?.warnings || {};
      tdxWatchlist = (preparedScheme.categories.watchlist || []).filter(code => valid.has(code));
      category = value.filters.category; market = value.filters.market; search.value = value.filters.search;
      groupSelections.clear(); for (const [kind, id] of Object.entries(value.filters.groups)) if (groups[kind]?.some(group => group.id === id)) groupSelections.set(kind, id);
      adjustment = value.adjustment; adjustmentSelect.value = adjustment; page = 0;
      selected.clear(); for (const time of value.chart.selectedTimes) selected.add(time);
      sharedWindowDays = value.chart.windowDays || DEFAULT_WINDOW_DAYS;
      if (value.chart.indicators !== undefined) applyChartSettings(value.chart.indicators, true);
      viewStates.set(value.stock + ":" + adjustment, { windowDays: value.chart.windowDays, anchorStart: value.chart.anchorStart, dailyComparison: value.chart.dailyComparison });
      window.dailyReturnStats.setSettings(value.dailyThresholds);
      if (value.referenceMarkers !== undefined) await chartMarkers.restoreSettings(value.referenceMarkers);
      for (const button of document.querySelectorAll("[data-category]")) button.setAttribute("aria-pressed", String(button.dataset.category === category));
      for (const button of document.querySelectorAll("[data-market]")) button.setAttribute("aria-pressed", String(button.dataset.market === market));
      document.getElementById("stock-count").textContent = stocks.length;
      renderGroupControls(); renderNavigation();
      await marketStatistics.restoreState(value.statistics);
      await selectStock(value.stock, false, false, value.referenceMarkers !== undefined); showView(value.view);
      preparedScheme = null;
    }
  });
  initialize();
})();
