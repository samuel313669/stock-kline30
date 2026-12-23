/* Cached single-strategy review above the shared candlestick chart. */
(() => {
  "use strict";
  const engine = window.KlineTradingEngine, parameters = window.KlineIndicatorParameters;
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (value, unit = "", signed = false) => Number.isFinite(value) ? (signed && value > 0 ? "+" : "") + value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + unit : "—";
  const direction = value => value > 0 ? "up" : value < 0 ? "down" : "flat";
  const strategyTypes = ["全部", ...Object.keys(engine.templateGroups), "自定义"], typesByRules = new Map();
  const ruleShape = side => JSON.stringify([side.conditions.length > 1 ? side.mode : "", side.conditions.map(rule => [rule.left, rule.operator, rule.right.series || "number"]).sort()]);
  const strategyShape = strategy => ruleShape(strategy.entry) + "/" + ruleShape(strategy.exit);
  for (const [type, kinds] of Object.entries(engine.templateGroups)) for (const kind of kinds) {
    const strategy = engine.template(kind);
    typesByRules.set(strategyShape(strategy), type);
    typesByRules.set(strategyShape({ entry: strategy.exit, exit: strategy.entry }), type);
  }
  const strategyType = strategy => typesByRules.get(strategyShape(strategy)) || "自定义";
  const typeControls = label => `<div class="trading-type-filters indicator-strip" role="group" aria-label="${label}">${strategyTypes.map(type => `<button class="btn trading-type-filter" type="button" data-strategy-type="${type}" aria-pressed="false"><span>${type}</span><small>0</small></button>`).join("")}</div>`;
  const riskFilters = { all: "全部", better: "优于原策略", notBetter: "不优于原策略" };
  const benchmarkFilters = { all: "全部", better: "跑赢", notBetter: "未跑赢" };
  const tradeControls = (scope, isWindow = false) => {
    const label = isWindow ? "窗口交易次数" : "交易次数", suffix = isWindow ? "window-trades" : "trades";
    return `<div class="trading-trade-filter" data-trade-range="${isWindow ? "window" : "full"}" role="group" aria-label="筛选${scope}${label}"><span>${label}</span><input type="number" min="0" step="1" class="trading-minimum-${suffix}" placeholder="最少" aria-label="${scope}最少${label}"><span>—</span><input type="number" min="0" step="1" class="trading-maximum-${suffix}" placeholder="最多" aria-label="${scope}最多${label}"></div>`;
  };
  const filterControls = scope => `<div class="trading-risk-filter-row trading-result-filter-row"><label>止盈止损效果<select class="trading-risk-filter" aria-label="筛选${scope}止盈止损效果">${Object.entries(riskFilters).map(([value, name]) => `<option value="${value}">${name}</option>`).join("")}</select></label>${[["benchmark", "持有基准"], ["window-benchmark", "窗口基准"]].map(([kind, label]) => `<label>${label}<select class="trading-${kind}-filter" aria-label="筛选${scope}是否跑赢${label}">${Object.entries(benchmarkFilters).map(([value, name]) => `<option value="${value}">${name}</option>`).join("")}</select></label>`).join("")}${tradeControls(scope)}${tradeControls(scope, true)}</div><p class="trading-filter-error section-note" role="status" aria-live="polite" hidden></p><p class="trading-filter-scope section-note">基准按同范围收益严格比较，相同计入未跑赢；交易次数按完整回测平仓，窗口次数按窗口内卖出平仓计数，留空不限。成对卡片按最优结果筛选，保留两份结果。</p>`;
  const compareReturns = (value, benchmark) => Number.isFinite(value) && Number.isFinite(benchmark) ? value > benchmark ? "better" : "notBetter" : null;
  const validTradeCount = value => Number.isSafeInteger(value) && value >= 0;
  const matchesTradeBounds = (value, min, max) => min === null && max === null || validTradeCount(value)
    && (min === null || value >= min) && (max === null || value <= max);
  function riskComparison(result) {
    const before = result.riskOptimization?.baselineResult?.summary?.totalReturn ?? (result.riskEffect?.enabled ? result.riskEffect.before?.totalReturn : null);
    const after = result.summary?.totalReturn;
    return Number.isFinite(before) && Number.isFinite(after) ? after > before ? "better" : "notBetter" : null;
  }
  function returnTint(value) {
    if (!Number.isFinite(value) || value === 0) return "var(--panel2)";
    const magnitude = Math.abs(value), opacity = .04 + .14 * magnitude / (magnitude + 10);
    return `rgb(${value > 0 ? "241 107 115" : "69 199 145"} / ${opacity.toFixed(4)})`;
  }
  function riskDescription(strategy) {
    const risk = strategy.risk, items = [];
    for (const [field, side, label] of [["takeProfit", "takeEvents", "止盈"], ["stopLoss", "stopEvents", "止损"]]) {
      if (risk[field] != null) items.push(label + " " + fmt(risk[field], "%"));
      const events = risk[side]?.types || [];
      if (events.length) items.push("量价" + label + "：" + events.map(type => engine.volumeEventNames[type]).join(risk[side].mode === "all" ? "＋" : "／"));
    }
    if (items.length && (risk.takeEvents?.types.length || risk.stopEvents?.types.length)) items.push(risk.eventRelation === "all" ? "百分比与量价共同触发" : "百分比与量价任一触发");
    return items.join(" · ") || "未启用百分比或量价止盈止损";
  }
  function createTradingChartReview({ getChartPanel, settingsRoot, getChoices, getWindow, getBars = () => [], onSelect, onRun, onLocate, onDisplay, onFocusChart, onEditRisk = () => {}, getMarkerStyle = () => "line", onMarkerStyle = () => {} }) {
    let rows = [], selectedId = "", sequence = 0, active = false, running = false, dialogOrigin = null, selectedType = "全部", selectedRisk = "all";
    let selectedBenchmark = "all", selectedWindowBenchmark = "all", minimumTrades = null, maximumTrades = null;
    let minimumWindowTrades = null, maximumWindowTrades = null;
    const windowComparisons = new Map(), windowTradeCounts = new Map();
    const display = { points: true, returns: true }, storageKey = "kline30.trading-chart.v1";
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved?.version === 1) for (const key of Object.keys(display)) if (typeof saved[key] === "boolean") display[key] = saved[key];
      if (saved?.version === 1 && strategyTypes.includes(saved.type)) selectedType = saved.type;
      if (saved?.version === 1 && Object.hasOwn(riskFilters, saved.riskComparison)) selectedRisk = saved.riskComparison;
      if (saved?.version === 1) {
        if (Object.hasOwn(benchmarkFilters, saved.benchmarkComparison)) selectedBenchmark = saved.benchmarkComparison;
        if (Object.hasOwn(benchmarkFilters, saved.windowBenchmarkComparison)) selectedWindowBenchmark = saved.windowBenchmarkComparison;
        if (validTradeCount(saved.minimumTrades)) minimumTrades = saved.minimumTrades;
        if (validTradeCount(saved.maximumTrades)) maximumTrades = saved.maximumTrades;
        if (minimumTrades !== null && maximumTrades !== null && minimumTrades > maximumTrades) minimumTrades = maximumTrades = null;
        if (validTradeCount(saved.minimumWindowTrades)) minimumWindowTrades = saved.minimumWindowTrades;
        if (validTradeCount(saved.maximumWindowTrades)) maximumWindowTrades = saved.maximumWindowTrades;
        if (minimumWindowTrades !== null && maximumWindowTrades !== null && minimumWindowTrades > maximumWindowTrades) minimumWindowTrades = maximumWindowTrades = null;
      }
    } catch { /* Current-page controls remain usable without storage. */ }
    const toolbar = document.createElement("section"); toolbar.className = "trading-chart-review"; toolbar.hidden = true;
    toolbar.setAttribute("aria-label", "K线上的策略与收益");
    toolbar.setAttribute("aria-keyshortcuts", "Alt+J Alt+K");
    toolbar.innerHTML = `<div class="trading-chart-filter-row"><h3>图上策略</h3>${typeControls("筛选图上策略类型")}<button class="btn trading-chart-all" type="button" aria-haspopup="dialog">全部策略</button></div>${filterControls("图上策略")}<div class="trading-chart-selector"><div class="trading-chart-strategies indicator-strip" role="tablist" aria-label="查看已运行策略"></div></div><p class="trading-type-note section-note" role="status" aria-live="polite" hidden></p><div class="trading-result-context"><h4 class="trading-result-name">尚未回测</h4><small>完整回测</small><button class="btn trading-result-parameters" type="button" aria-haspopup="dialog" disabled>参数快照</button></div><div class="trading-chart-overview"><div class="trading-chart-metrics"></div></div><div class="trading-chart-display" role="group" aria-label="策略K线显示"><span class="trading-display-label">图上标注</span><button class="btn" type="button" data-trading-display="points">B/S买卖点</button><button class="btn" type="button" data-trading-display="returns">收益标注</button><details class="trading-display-settings"><summary>标注样式</summary><div class="trading-display-settings-body"></div></details></div><p class="trading-chart-range section-note" role="status" aria-live="polite"></p>`;
    const strip = toolbar.querySelector(".trading-chart-strategies"), metrics = toolbar.querySelector(".trading-chart-metrics"), rangeNote = toolbar.querySelector(".trading-chart-range");
    const advancedFilters = document.createElement("details"); advancedFilters.className = "trading-review-extra";
    advancedFilters.innerHTML = '<summary>筛选</summary><div class="trading-review-extra-body"></div>';
    advancedFilters.querySelector("div").append(...toolbar.querySelectorAll(".trading-result-filter-row, .trading-filter-error, .trading-filter-scope"));
    toolbar.querySelector(".trading-chart-all").before(advancedFilters);
    const strategyPicker = document.createElement("details"); strategyPicker.className = "trading-strategy-picker";
    strategyPicker.innerHTML = "<summary>已运行策略列表</summary>";
    toolbar.querySelector(".trading-chart-selector").append(strategyPicker);
    strategyPicker.append(strip);
    const switcher = document.createElement("div"); switcher.className = "trading-chart-switcher";
    switcher.setAttribute("role", "group"); switcher.setAttribute("aria-label", "切换图上策略");
    switcher.innerHTML = '<button class="btn" type="button" data-review-step="-1" aria-label="上一项图上策略" aria-keyshortcuts="Alt+J" title="上一项图上策略（Alt+J），按当前筛选循环切换">‹ <kbd>Alt+J</kbd></button><button class="btn" type="button" data-review-step="1" aria-label="下一项图上策略" aria-keyshortcuts="Alt+K" title="下一项图上策略（Alt+K），按当前筛选循环切换"><kbd>Alt+K</kbd> ›</button>';
    toolbar.querySelector(".trading-chart-all").before(switcher);
    const riskPanel = document.createElement("details"); riskPanel.className = "trading-chart-risk"; riskPanel.hidden = true;
    riskPanel.setAttribute("aria-label", "图上策略止盈止损收益");
    riskPanel.innerHTML = '<div class="trading-chart-risk-heading"><h5>止盈止损收益</h5><span class="trading-chart-risk-scope">完整回测</span><button class="btn" type="button" data-chart-edit-risk>止盈止损范围</button></div><p class="trading-chart-risk-config"></p><div class="trading-chart-risk-metrics"></div><details class="trading-chart-risk-trades"><summary>触发成交收益</summary><div class="trading-chart-risk-exits"></div><p class="section-note trading-chart-risk-note"></p></details>';
    riskPanel.insertAdjacentHTML("afterbegin", "<summary>止盈止损收益对比</summary>");
    toolbar.querySelector(".trading-chart-overview").after(riskPanel);
    riskPanel.querySelector("[data-chart-edit-risk]").addEventListener("click", onEditRisk);
    const markerControl = document.createElement("label"); markerControl.className = "trading-marker-control";
    markerControl.innerHTML = `<span>全部样式</span><select class="trading-marker-style" aria-label="统一回测事件标记样式">${window.KlineIndicators.markerStyleOptions(true)}</select>`;
    toolbar.querySelector(".trading-display-settings-body").append(markerControl);
    const classControls = document.createElement("span"); classControls.className = "trading-marker-classes";
    classControls.innerHTML = [["signal", "收盘信号"], ["trade", "成交买卖点"]].map(([kind, label]) => `<label class="trading-marker-control"><span>${label}</span><select class="trading-marker-class-style" data-marker-kind="${kind}" aria-label="回测${label}样式">${window.KlineIndicators.markerStyleOptions()}</select></label>`).join("");
    toolbar.querySelector(".trading-display-settings-body").append(classControls);
    const syncMarkerStyle = () => {
      markerControl.querySelector("select").value = getMarkerStyle();
      classControls.querySelectorAll("select").forEach(select => { select.value = getMarkerStyle(select.dataset.markerKind); });
    };
    syncMarkerStyle(); markerControl.querySelector("select").addEventListener("change", event => onMarkerStyle(event.target.value));
    classControls.querySelectorAll("select").forEach(select => select.addEventListener("change", () => onMarkerStyle(select.value, select.dataset.markerKind)));
    const viewed = document.createElement("div"); viewed.className = "trading-viewed-strategy";
    viewed.innerHTML = '<span>正在查看：<strong class="trading-viewed-name">尚未回测</strong></span><button class="btn trading-viewed-parameters" type="button" disabled>查看参数</button>';
    settingsRoot.querySelector(".trading-editor").prepend(viewed);
    const chooser = document.createElement("dialog"); chooser.className = "trading-review-dialog"; chooser.setAttribute("aria-labelledby", "trading-review-title");
    chooser.innerHTML = `<div class="section-heading"><h3 id="trading-review-title">全部策略</h3><button class="btn" type="button" data-review-close aria-label="关闭策略选择">×</button></div>${typeControls("筛选全部策略类型")}${filterControls("全部策略")}<label class="trading-review-search-label">查找策略<input type="search" class="trading-review-search" placeholder="策略名称、版本或日期" aria-label="查找图上策略"></label><div class="trading-review-list"></div><p class="section-note">已运行结果直接查看；未运行策略可运行并查看，暂不判断收益效果和交易次数。切换结果保留K线窗口和右侧草稿。</p>`;
    const snapshot = document.createElement("dialog"); snapshot.className = "trading-review-dialog"; snapshot.setAttribute("aria-labelledby", "trading-snapshot-title");
    snapshot.innerHTML = '<div class="section-heading"><h3 id="trading-snapshot-title">回测参数快照</h3><button class="btn" type="button" data-review-close aria-label="关闭参数快照">×</button></div><div class="trading-review-snapshot"></div>';
    document.body.append(chooser, snapshot);
    const current = () => {
      const row = rows.find(row => row.id === selectedId || row.id + ":without" === selectedId);
      return row ? { ...row, optimizationResult: row.result, result: selectedId === row.id + ":without" ? row.result.riskOptimization.baselineResult : row.result } : null;
    };
    const viewTitle = row => title(row) + (row.optimizationResult?.riskOptimization ? selectedId.endsWith(":without") ? " · 不使用止盈止损" : " · 使用最优止盈止损" : "");
    const matchesType = strategy => selectedType === "全部" || strategyType(strategy) === selectedType;
    const matchesRisk = result => selectedRisk === "all" || riskComparison(result) === selectedRisk;
    const matchesBenchmark = result => selectedBenchmark === "all" || compareReturns(result.summary?.totalReturn, result.summary?.benchmarkReturn) === selectedBenchmark;
    const matchesWindowBenchmark = result => selectedWindowBenchmark === "all" || windowComparisons.get(result) === selectedWindowBenchmark;
    const matchesTrades = result => matchesTradeBounds(result.summary?.closedTrades, minimumTrades, maximumTrades);
    const windowTradesActive = () => minimumWindowTrades !== null || maximumWindowTrades !== null;
    const matchesWindowTrades = result => matchesTradeBounds(windowTradeCounts.get(result), minimumWindowTrades, maximumWindowTrades);
    const matchesResultFilters = result => matchesRisk(result) && matchesBenchmark(result) && matchesWindowBenchmark(result) && matchesTrades(result) && matchesWindowTrades(result);
    const matchesFilters = row => matchesType(row.result.strategy) && matchesResultFilters(row.result);
    function updateWindowFilters() {
      windowComparisons.clear(); windowTradeCounts.clear();
      if (selectedWindowBenchmark === "all" && !windowTradesActive()) return;
      const viewport = getWindow(), bars = getBars();
      for (const row of rows) {
        if (selectedWindowBenchmark !== "all") windowComparisons.set(row.result, compareReturns(engine.windowPerformance(row.result, viewport)?.returnPct, engine.windowBenchmark(row.result, bars, viewport)?.returnPct));
        if (windowTradesActive()) windowTradeCounts.set(row.result, engine.windowTradeCount(row.result, viewport));
      }
    }
    function persistDisplay() {
      try { localStorage.setItem(storageKey, JSON.stringify({ version: 1, type: selectedType, riskComparison: selectedRisk,
        benchmarkComparison: selectedBenchmark, windowBenchmarkComparison: selectedWindowBenchmark, minimumTrades, maximumTrades, minimumWindowTrades, maximumWindowTrades, ...display })); } catch { /* Keep current-page selection. */ }
    }
    function renderTypes() {
      for (const root of [toolbar, chooser]) {
        root.querySelector(".trading-risk-filter").value = selectedRisk;
        root.querySelector(".trading-benchmark-filter").value = selectedBenchmark;
        root.querySelector(".trading-window-benchmark-filter").value = selectedWindowBenchmark;
        for (const [kind, value] of [["minimum", minimumTrades], ["maximum", maximumTrades], ["minimum-window", minimumWindowTrades], ["maximum-window", maximumWindowTrades]]) {
          const input = root.querySelector(`.trading-${kind}-trades`);
          if (document.activeElement !== input && input.getAttribute("aria-invalid") !== "true") input.value = value ?? "";
        }
        for (const button of root.querySelectorAll("[data-strategy-type]")) {
          const type = button.dataset.strategyType;
          button.setAttribute("aria-pressed", String(type === selectedType));
          button.querySelector("small").textContent = rows.filter(row => matchesResultFilters(row.result) && (type === "全部" || strategyType(row.result.strategy) === type)).length;
        }
      }
    }
    function revealType() {
      for (const root of [toolbar, chooser]) {
        const filters = root.querySelector(".trading-type-filters"), button = filters.querySelector('[aria-pressed="true"]');
        const area = filters.getBoundingClientRect(), selected = button.getBoundingClientRect();
        if (selected.left < area.left) filters.scrollLeft += selected.left - area.left;
        else if (selected.right > area.right) filters.scrollLeft += selected.right - area.right;
      }
      const tab = strip.querySelector('[aria-selected="true"]');
      if (tab) {
        const area = strip.getBoundingClientRect(), selected = tab.getBoundingClientRect();
        if (selected.left < area.left) strip.scrollLeft += selected.left - area.left;
        else if (selected.right > area.right) strip.scrollLeft += selected.right - area.right;
      }
    }
    function filterType(type) {
      if (!strategyTypes.includes(type) || type === selectedType) return;
      selectedType = type; persistDisplay(); strip.scrollLeft = 0; render(); revealType();
    }
    const signature = result => JSON.stringify([result.period, result.start, result.end, result.observedStart, result.observedEnd, result.strategy,
      result.riskOptimization ? [result.riskOptimization.stopLossRange, result.riskOptimization.takeProfitRange] : null]);
    function mount() {
      const panel = getChartPanel();
      if (panel && toolbar.parentElement !== panel) panel.prepend(toolbar);
      toolbar.hidden = !active;
    }
    function register(result, label) {
      const key = signature(result), found = rows.find(row => row.key === key);
      if (found) { if (label) found.label = label; return found; }
      const row = { id: "chart-strategy-" + (++sequence), key, result, label: label || result.strategy.name };
      rows.push(row); return row;
    }
    function title(row) {
      const sameName = rows.filter(other => other.result.strategy.name === row.result.strategy.name);
      return row.result.strategy.name + (sameName.length > 1 ? " · 版本" + (sameName.findIndex(other => other.id === row.id) + 1) : "");
    }
    function tradeStats(summary, compact = false) { return compact ? `${fmt(summary.winRate, "%")} · ${summary.closedTrades}次` : `胜率 ${fmt(summary.winRate, "%")} · 交易 ${summary.closedTrades}次`; }
    function renderWindow() {
      const row = current();
      const viewport = getWindow(), windowMetric = metrics.querySelector('[data-trading-window-benchmark]'), benchmark = row ? engine.windowBenchmark(row.result, getBars(), viewport) : null;
      const performance = row ? engine.windowPerformance(row.result, viewport) : null, returnMetric = metrics.querySelector('[data-trading-window-return] strong');
      const windowGroup = metrics.querySelector(".trading-window-metrics");
      if (windowGroup) windowGroup.dataset.windowRange = benchmark ? `当前窗口 · ${benchmark.start}—${benchmark.end} · ${benchmark.count}根` : "当前窗口 · 无可用行情";
      if (returnMetric) { returnMetric.textContent = fmt(performance?.returnPct, "%", true); returnMetric.className = direction(performance?.returnPct); }
      if (windowMetric) {
        const value = windowMetric.querySelector("strong"); value.textContent = fmt(benchmark?.returnPct, "%", true); value.className = direction(benchmark?.returnPct);
        windowMetric.title = "可见窗口与回测区间的交集，首根开盘满仓买入，计入本次费率和滑点，按窗口末根收盘计值";
      }
      if (!row) { rangeNote.textContent = running ? "正在计算，完成后显示策略买卖点与收益。" : "选择模板自动回测，或从全部策略运行并查看。"; return; }
      const result = row.result, dates = [result.start, result.end];
      const windowClosedTrades = engine.windowTradeCount(result, viewport);
      let trades = result.trades;
      if (viewport) {
        const winStart = result.period === "cycle"
          ? (result.cycleIntervals?.find(item => item.end === viewport.start)?.start || viewport.labelStart || viewport.start)
          : viewport.start;
        const winEnd = result.period === "cycle" && viewport.end?.length === 10 ? viewport.end + " 23:59" : viewport.end;
        trades = trades.filter(trade => {
          if (result.period === "cycle") {
            const buyAt = trade.buyBarAt || (trade.buyDate ? trade.buyDate + " " + (trade.buyTime || "00:00") : null);
            const sellAt = trade.sellBarAt || (trade.sellDate ? trade.sellDate + " " + (trade.sellTime || "00:00") : null);
            return [buyAt, sellAt].some(at => at && at >= winStart && at <= winEnd);
          }
          return [trade.buyDate, trade.sellDate].some(date => date && date >= winStart && date <= winEnd);
        });
      }
      rangeNote.textContent = `全回测 ${dates.join("—")} · ${parameters.periodNames[result.period]} · ${!result.trades.length ? "本区间无成交" : !trades.length ? "当前窗口无成交" : "当前窗口 " + trades.length + "笔交易"} · 窗口已平仓 ${windowClosedTrades === null ? "—" : windowClosedTrades + "笔"}${benchmark ? " · 窗口基准 " + benchmark.start + " " + benchmark.startTime + "—" + benchmark.end + " " + benchmark.endTime + "（" + benchmark.count + "根）" : " · 窗口基准：无可用行情"}${running ? " · 正在计算新结果，当前显示已完成回测" : ""}`;
    }
    function renderRisk(row) {
      riskPanel.hidden = !row;
      if (!row) return;
      const { result } = row, optimized = row.optimizationResult, effect = optimized.riskOptimization ? optimized.riskEffect : result.riskEffect;
      const risk = optimized.riskOptimization ? optimized.strategy.risk : result.strategy.risk, description = riskDescription({ risk });
      const enabled = effect?.enabled ?? Boolean(risk.takeProfit != null || risk.stopLoss != null || risk.takeEvents?.types.length || risk.stopEvents?.types.length);
      riskPanel.querySelector(".trading-chart-risk-config").textContent = description + (optimized.riskOptimization ? ` · 已搜索${optimized.riskOptimization.tested}组 · 完整区间收益最高` : "");
      riskPanel.querySelector(".trading-chart-risk-metrics").innerHTML = effect && enabled
        ? [["不使用止盈止损", effect.before.totalReturn, "%", "before"], [optimized.riskOptimization ? "使用最优止盈止损" : "启用当前条件", effect.after.totalReturn, "%", "after"], ["收益变化", effect.change.totalReturn, "百分点", "change"]]
          .map(([label, value, unit, key]) => `<div data-chart-risk="${key}"><span>${label}</span><strong class="${direction(value)}">${fmt(value, unit, true)}</strong></div>`).join("")
        : `<p class="section-note">${enabled ? "该结果缺少启用前后的对照，请重新回测。" : "当前收益 " + fmt(result.summary.totalReturn, "%", true) + "；配置条件并回测后，显示启用前后的收益对比。"}</p>`;
      const details = riskPanel.querySelector(".trading-chart-risk-trades"); details.hidden = !enabled;
      const closed = result.trades.filter(trade => trade.status === "closed");
      const groups = ["止盈", "止损"].map(label => {
        const trades = closed.filter(trade => trade.reason.includes(label));
        return { label, count: trades.length, profit: trades.reduce((sum, trade) => sum + trade.netProfit, 0) };
      });
      details.querySelector("summary").textContent = "触发成交收益 · " + groups.map(group => group.label + " " + group.count + "笔").join(" · ");
      riskPanel.querySelector(".trading-chart-risk-exits").innerHTML = groups.map(({ label, count, profit }) => `<div data-chart-risk-exit="${label === "止盈" ? "takeProfit" : "stopLoss"}"><span>${label}成交净盈亏</span><strong class="${direction(profit)}">${fmt(profit, "元", true)}</strong><small>${count}笔实际平仓</small></div>`).join("");
      riskPanel.querySelector(".trading-chart-risk-note").textContent = "以上对比使用完整回测区间，保留卖出条件、最长持有、仓位和成本。成交统计对应当前查看结果，净盈亏含费用与滑点，未平仓及待执行信号不计。"
        + (closed.some(trade => trade.reason.includes("止盈") && trade.reason.includes("止损")) ? "同笔同时触发止盈与止损时计入两类，金额不能直接相加。" : "");
    }
    function render() {
      mount();
      updateWindowFilters();
      const focusedId = document.activeElement?.dataset.reviewSelect, scroll = strip.scrollLeft, row = current();
      const visible = rows.filter(matchesFilters), tabStop = visible.some(item => item.id === selectedId || item.id + ":without" === selectedId) ? selectedId : visible[0]?.id;
      renderTypes();
      for (const button of switcher.querySelectorAll("button")) button.disabled = !visible.length;
      strip.innerHTML = visible.length ? visible.map(item => {
        const optimized = item.result.riskOptimization;
        const variants = optimized ? [["without", optimized.baselineResult, "不使用止盈止损"], ["optimized", item.result, "使用最优止盈止损"]] : [["optimized", item.result, title(item)]];
        const buttons = variants.map(([variant, result, label]) => {
          const id = item.id + (variant === "without" ? ":without" : "");
          return `<button class="btn trading-chart-strategy" type="button" role="tab" data-review-select="${id}" data-risk-variant="${variant}" aria-selected="${id === selectedId}" tabindex="${id === tabStop ? 0 : -1}" style="--strategy-return-background:${returnTint(result.summary.totalReturn)}" title="${esc(title(item) + " · " + label + " · " + riskDescription(result.strategy))}"><span>${esc(label)}</span><b class="${direction(result.summary.totalReturn)}">${fmt(result.summary.totalReturn, "%", true)}</b><small class="trading-chart-trade-stats">${tradeStats(result.summary, true)}</small>${!optimized && result.riskEffect?.enabled ? `<small class="trading-chart-risk-label">止盈止损 ${fmt(result.riskEffect.change.totalReturn, "百分点", true)}</small>` : ""}</button>`;
        }).join("");
        return optimized ? `<article class="trading-chart-strategy-card" aria-label="${esc(title(item))}"><h4>${esc(title(item))}</h4>${buttons}<small class="trading-chart-risk-label">最优：止盈${fmt(item.result.strategy.risk.takeProfit, "%")} / 止损${fmt(item.result.strategy.risk.stopLoss, "%")}</small></article>` : buttons;
      }).join("") : `<span class="trading-chart-empty">${rows.length ? selectedRisk === "all" && selectedBenchmark === "all" && selectedWindowBenchmark === "all" && minimumTrades === null && maximumTrades === null && !windowTradesActive() ? "该类型暂无已运行结果，可从“全部策略”运行并查看。" : "当前筛选暂无已运行结果，可调整筛选或从“全部策略”运行并查看。" : "暂无已运行结果"}</span>`;
      const typeNote = toolbar.querySelector(".trading-type-note");
      const excluded = row ? [!matchesType(row.result.strategy) ? "类型" : "", !matchesRisk(row.optimizationResult) ? "止盈止损效果" : "",
        !matchesBenchmark(row.optimizationResult) ? "持有基准" : "", !matchesWindowBenchmark(row.optimizationResult) ? "窗口基准" : "", !matchesTrades(row.optimizationResult) ? "交易次数" : "", !matchesWindowTrades(row.optimizationResult) ? "窗口交易次数" : ""].filter(Boolean) : [];
      typeNote.hidden = !excluded.length;
      typeNote.textContent = typeNote.hidden ? "" : `正在查看“${title(row)}”（${strategyType(row.result.strategy)}），不在当前${excluded.join("及")}筛选内。`;
      strip.scrollLeft = scroll;
      if (focusedId) strip.querySelector(`[data-review-select="${focusedId}"]`)?.focus({ preventScroll: true });
      viewed.querySelector(".trading-viewed-name").textContent = row ? viewTitle(row) : "尚未回测";
      viewed.querySelector(".trading-viewed-parameters").disabled = !row;
      toolbar.querySelector(".trading-result-name").textContent = row ? viewTitle(row) : "尚未回测";
      toolbar.querySelector(".trading-result-parameters").disabled = !row;
      const result = row?.result, s = result?.summary;
      metrics.innerHTML = [["总收益", s?.totalReturn, "%", true],
        ["持有基准", s?.benchmarkReturn, "%", true, "区间首根开盘满仓买入，计入本次费率和滑点，期末按收盘价计值"],
        ["超额收益", s?.excessReturn, "百分点", true, "完整回测区间的策略收益减去持有基准收益，单位为百分点"],
        ["盈亏", s ? s.equity - result.strategy.capital : null, "元", true], ["最大回撤", s?.maxDrawdown, "%"], ["已平仓", s?.closedTrades, "笔"], ["胜率", s?.winRate, "%"]]
        .map(([label, value, unit, sign, tip], index) => `<div class="${index < 3 ? "trading-metric-primary trading-metric-" + index : "trading-metric-stat"}"${tip ? ` title="${tip}"` : ""}><span>${label}</span><strong class="${sign ? direction(value) : ""}">${unit === "笔" && Number.isFinite(value) ? value + unit : fmt(value, unit, sign)}</strong></div>`).join("")
        + '<section class="trading-window-metrics" aria-label="当前窗口收益与基准"><div data-trading-window-return title="窗口首根开盘成交前的策略权益到末根收盘权益的收益，包含窗口内成交费用及已有持仓涨跌"><span>窗口收益</span><strong>—</strong></div><div data-trading-window-benchmark><span>窗口基准</span><strong>—</strong></div></section>';
      for (const button of toolbar.querySelectorAll("[data-trading-display]")) button.setAttribute("aria-pressed", String(display[button.dataset.tradingDisplay]));
      renderRisk(row);
      renderWindow();
      if (chooser.open) renderChoices();
    }
    function select(id, { scroll = true } = {}) {
      const row = rows.find(item => item.id === id || item.id + ":without" === id); if (!row) return;
      selectedId = id; onSelect(current().result); render();
      if (scroll) strip.querySelector(`[data-review-select="${id}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    function step(direction) {
      if (!active || chooser.open || snapshot.open || ![-1, 1].includes(direction)) return false;
      const ids = [...strip.querySelectorAll("[data-review-select]")].map(button => button.dataset.reviewSelect);
      if (!ids.length) return false;
      const index = ids.indexOf(selectedId), next = index < 0 ? direction > 0 ? 0 : ids.length - 1 : (index + direction + ids.length) % ids.length;
      if (ids[next] === selectedId) return true;
      const focusedStrip = strip.contains(document.activeElement);
      select(ids[next], { scroll: false }); revealType();
      if (focusedStrip) strip.querySelector(`[data-review-select="${ids[next]}"]`)?.focus({ preventScroll: true });
      return true;
    }
    strip.addEventListener("click", event => { const button = event.target.closest("[data-review-select]"); if (button) select(button.dataset.reviewSelect); });
    strip.addEventListener("wheel", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || strip.scrollWidth <= strip.clientWidth) return;
      const previous = strip.scrollLeft; strip.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1);
      if (strip.scrollLeft !== previous) { event.preventDefault(); event.stopPropagation(); }
    }, { passive: false });
    strip.addEventListener("keydown", event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onFocusChart(); return; }
      const buttons = [...strip.querySelectorAll("button")], index = buttons.indexOf(event.target);
      if (index < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
      for (const button of buttons) button.tabIndex = -1;
      buttons[next].tabIndex = 0; buttons[next].focus({ preventScroll: true }); buttons[next].scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    toolbar.addEventListener("click", event => {
      const stepButton = event.target.closest("[data-review-step]"); if (stepButton) { step(Number(stepButton.dataset.reviewStep)); return; }
      const type = event.target.closest("[data-strategy-type]"); if (type) { filterType(type.dataset.strategyType); return; }
      const button = event.target.closest("[data-trading-display]"); if (!button) return;
      const key = button.dataset.tradingDisplay; display[key] = !display[key];
      persistDisplay();
      render(); onDisplay({ ...display });
    });
    function renderTradeErrors() {
      for (const root of [toolbar, chooser]) {
        const errors = [...new Set([...root.querySelectorAll('.trading-trade-filter input[aria-invalid="true"]')].map(field => field.validationMessage))];
        root.querySelector(".trading-filter-error").textContent = errors.join(" ");
        root.querySelector(".trading-filter-error").hidden = !errors.length;
      }
    }
    for (const root of [toolbar, chooser]) {
      for (const [kind, options, read, write] of [
        ["risk", riskFilters, () => selectedRisk, value => { selectedRisk = value; }],
        ["benchmark", benchmarkFilters, () => selectedBenchmark, value => { selectedBenchmark = value; }],
        ["window-benchmark", benchmarkFilters, () => selectedWindowBenchmark, value => { selectedWindowBenchmark = value; }]
      ]) root.querySelector(`.trading-${kind}-filter`).addEventListener("change", event => {
        const value = event.target.value;
        if (!Object.hasOwn(options, value) || value === read()) return;
        write(value); persistDisplay(); strip.scrollLeft = 0; render(); revealType();
      });
      for (const group of root.querySelectorAll(".trading-trade-filter")) {
        const tradeInputs = [...group.querySelectorAll("input")], isWindow = group.dataset.tradeRange === "window", label = isWindow ? "窗口交易次数" : "交易次数";
        for (const input of tradeInputs) input.addEventListener("input", () => {
          tradeInputs.forEach(field => field.setCustomValidity(""));
          const [min, max] = tradeInputs.map(field => field.value === "" ? null : Number(field.value));
          const invalid = tradeInputs.some(field => !field.validity.valid) || [min, max].some(value => value !== null && !validTradeCount(value));
          const error = invalid ? label + "须为不小于0的整数。" : min !== null && max !== null && min > max ? "最少" + label + "不能大于最多" + label + "。" : "";
          tradeInputs.forEach(field => { field.setAttribute("aria-invalid", String(Boolean(error))); field.setCustomValidity(error); });
          if (error) { renderTradeErrors(); return; }
          for (const other of [toolbar, chooser]) other.querySelectorAll(`[data-trade-range="${group.dataset.tradeRange}"] input`)
            .forEach(field => { field.setCustomValidity(""); field.setAttribute("aria-invalid", "false"); });
          renderTradeErrors();
          if (isWindow) { minimumWindowTrades = min; maximumWindowTrades = max; }
          else { minimumTrades = min; maximumTrades = max; }
          persistDisplay(); strip.scrollLeft = 0; render(); revealType();
        });
      }
      const filters = root.querySelector(".trading-type-filters");
      filters.addEventListener("wheel", event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || filters.scrollWidth <= filters.clientWidth) return;
        const previous = filters.scrollLeft; filters.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? filters.clientWidth : 1);
        if (filters.scrollLeft !== previous) { event.preventDefault(); event.stopPropagation(); }
      }, { passive: false });
      filters.addEventListener("keydown", event => {
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const buttons = [...filters.querySelectorAll("button")], index = buttons.indexOf(event.target);
        if (index < 0) return;
        event.preventDefault(); event.stopPropagation();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
        filterType(buttons[next].dataset.strategyType); buttons[next].focus({ preventScroll: true }); buttons[next].scrollIntoView?.({ block: "nearest", inline: "nearest" });
      });
    }
    async function open(dialog, origin) {
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { return; } }
      dialogOrigin = origin; dialog.showModal();
      if (dialog === chooser) revealType();
      (dialog.querySelector(".trading-review-search") || dialog.querySelector("button"))?.focus({ preventScroll: true });
    }
    for (const dialog of [chooser, snapshot]) {
      dialog.addEventListener("click", event => { if (event.target.closest("[data-review-close]")) dialog.close(); });
      dialog.addEventListener("keydown", event => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); dialog.close(); } });
      dialog.addEventListener("close", () => { if (dialogOrigin?.isConnected) dialogOrigin.focus({ preventScroll: true }); });
    }
    function renderChoices() {
      const query = chooser.querySelector(".trading-review-search").value.trim().toLowerCase(), list = chooser.querySelector(".trading-review-list");
      const cached = rows.filter(row => matchesFilters(row) && (row.label + " " + title(row) + " " + row.result.start + " " + row.result.end).toLowerCase().includes(query));
      const choices = getChoices().filter(row => matchesType(row.strategy) && row.label.toLowerCase().includes(query) && !rows.some(cached => JSON.stringify(cached.result.strategy) === JSON.stringify(row.strategy)));
      list.innerHTML = '<h4>已运行结果 · ' + cached.length + '</h4>' + cached.map(row => `<div class="trading-review-choice"><div><strong>${esc(title(row))}</strong><span>${esc(row.label)} · ${row.result.start}—${row.result.end}</span><span>${tradeStats(row.result.summary)} · 回撤 ${fmt(row.result.summary.maxDrawdown, "%")}</span></div><b class="${direction(row.result.summary.totalReturn)}">${fmt(row.result.summary.totalReturn, "%", true)}</b><button class="btn" type="button" data-review-select="${row.id}" aria-pressed="${row.id === selectedId}">${row.id === selectedId ? "正在查看" : "查看K线"}</button></div>`).join("")
        + (choices.length ? '<h4>可运行策略</h4>' + choices.map(row => `<div class="trading-review-choice"><div><strong>${esc(row.label)}</strong><span>尚未运行</span></div><button class="btn" type="button" data-review-run="${esc(row.id)}" ${running ? "disabled" : ""}>运行并查看</button></div>`).join("") : "")
        + (!cached.length && !choices.length ? '<p class="section-note">没有匹配的策略。</p>' : "");
    }
    toolbar.querySelector(".trading-chart-all").addEventListener("click", event => { chooser.querySelector(".trading-review-search").value = ""; renderChoices(); open(chooser, event.currentTarget); });
    chooser.querySelector(".trading-review-search").addEventListener("input", renderChoices);
    chooser.addEventListener("click", event => {
      const button = event.target.closest("button"); if (!button) return;
      if (button.dataset.strategyType) { filterType(button.dataset.strategyType); return; }
      if (button.dataset.reviewSelect) { chooser.close(); select(button.dataset.reviewSelect); }
      if (button.dataset.reviewRun && !running) { const row = getChoices().find(row => row.id === button.dataset.reviewRun); if (row) { chooser.close(); onRun(row.strategy); } }
    });
    function showSnapshot(event) {
      const row = current(); if (!row) return;
      const result = row.result, strategy = result.strategy, basePeriod = result.cycleContext?.basePeriod || result.period;
      const catalog = engine.catalog(strategy, result.period, basePeriod), label = key => catalog.find(item => item.key === key)?.label || key;
      const rule = side => strategy[side].conditions.map(item => `${label(item.left)} ${engine.operators[item.operator]} ${item.right.series ? label(item.right.series) : item.right.value}`).join(strategy[side].mode === "all" ? "；且 " : "；或 ") || "使用退出控制";
      const resolved = result.effectiveParameters || engine.resolveStrategyParameters(strategy.parameters, result.period, basePeriod), groups = [...new Set(catalog.filter(item => engine.usedKeys(strategy).includes(item.key)).map(item => item.group).filter(Boolean))];
      snapshot.querySelector(".trading-review-snapshot").innerHTML = `<h4>${esc(row.label)}</h4><p>${result.start}—${result.end} · ${parameters.periodNames[result.period]}</p><dl><dt>初始资金 / 单次仓位</dt><dd>${fmt(strategy.capital, "元")} / ${fmt(strategy.position, "%")}</dd><dt>每次费率 / 单边滑点</dt><dd>${fmt(strategy.costs.fee, "%")} / ${fmt(strategy.costs.slippage, "%")}</dd><dt>买入条件</dt><dd>${esc(rule("entry"))}</dd><dt>卖出条件</dt><dd>${esc(rule("exit"))}</dd><dt>止盈 / 止损 / 最长持有</dt><dd>${fmt(strategy.risk.takeProfit, "%")} / ${fmt(strategy.risk.stopLoss, "%")} / ${strategy.risk.maxBars ?? "—"}根</dd><dt>量价退出</dt><dd>${esc(["takeEvents", "stopEvents"].map(side => (side === "takeEvents" ? "止盈：" : "止损：") + (strategy.risk[side].types.map(type => engine.volumeEventNames[type]).join("、") || "未启用") + (strategy.risk[side].mode === "all" ? "（全部满足）" : "（任一满足）")).join("；"))}</dd><dt>百分比与量价组合</dt><dd>${strategy.risk.eventRelation === "all" ? "共同触发" : "任一触发"}；均量 ${strategy.risk.volumePeriod}日 / 天地量 ${strategy.risk.volumeRecordPeriod}日；放量 ${strategy.risk.volumeMultiplier}倍 / 缩量 ${strategy.risk.shrinkMultiplier}倍</dd>${Object.values(result.referenceMeta?.sources || {}).map(source => `<dt>参考行情</dt><dd>${esc(source.name || "—")} · ${esc(source.id || "个股日线")} · ${esc(source.signature || "—")}</dd>`).join("")}${groups.map(group => `<dt>${esc(parameters.definitions[group].label)} · ${parameters.periodNames[engine.groupPeriod(group, result.period, basePeriod)] || "不支持"}参数</dt><dd>${esc(parameters.summary(group, resolved[group]))}</dd>`).join("")}</dl><p class="section-note">该快照对应已运行结果，查看不会更改右侧配置。</p>`;
      for (const group of groups) if (parameters.definitions[group].note) snapshot.querySelector(".trading-review-snapshot").insertAdjacentHTML("beforeend", `<p class="section-note">${esc(parameters.definitions[group].note)}</p>`);
      if (row.optimizationResult.riskOptimization) {
        const options = row.optimizationResult.riskOptimization, range = value => value.enabled ? `${fmt(value.min, "%")}—${fmt(value.max, "%")}，步长${fmt(value.step, "%")}` : "未启用（同时关闭此侧量价条件）";
        snapshot.querySelector(".trading-review-snapshot").insertAdjacentHTML("beforeend", `<dl><dt>止损搜索范围</dt><dd>${range(options.stopLossRange)}</dd><dt>止盈搜索范围</dt><dd>${range(options.takeProfitRange)}</dd></dl><p class="section-note">${esc(viewTitle(row))}；完整回测区间收益最高，搜索${options.tested}组；收益相同时依次优先较低回撤、止损和止盈。查看不会更改右侧草稿。</p>`);
      }
      open(snapshot, event.currentTarget);
    }
    viewed.querySelector("button").addEventListener("click", showSnapshot);
    toolbar.querySelector(".trading-result-parameters").addEventListener("click", showSnapshot);
    render();
    const typeResize = typeof ResizeObserver === "function" ? new ResizeObserver(revealType) : null;
    if (typeResize) for (const root of [toolbar, chooser]) typeResize.observe(root.querySelector(".trading-type-filters"));
    else window.addEventListener("resize", revealType);
    return {
      setActive(value) { active = value; mount(); if (value) revealType(); else { chooser.close(); snapshot.close(); } },
      setRunning(value) { running = value; renderWindow(); if (chooser.open) renderChoices(); },
      show(result) {
        const parent = rows.find(row => row.result.riskOptimization?.baselineResult === result);
        selectedId = parent ? parent.id + ":without" : register(result).id; render();
      },
      addResults(values, { prioritize = false } = {}) {
        const added = [...new Set(values.map(row => register(row.result, row.label)))];
        if (prioritize) { const included = new Set(added); rows = [...added, ...rows.filter(row => !included.has(row))]; }
        updateWindowFilters();
        if (!current() && rows.length) select((rows.find(matchesFilters) || rows[0]).id, { scroll: false }); else render();
      },
      reset() { rows = []; selectedId = ""; chooser.close(); snapshot.close(); render(); },
      step,
      syncWindow() { if (selectedWindowBenchmark === "all" && !windowTradesActive()) renderWindow(); else render(); },
      syncMarkerStyle,
      getDisplay: () => ({ ...display }),
      getRiskComparison: () => current()?.optimizationResult.riskOptimization ? current().optimizationResult : null,
      dispose() { typeResize?.disconnect(); window.removeEventListener("resize", revealType); toolbar.remove(); viewed.remove(); chooser.remove(); snapshot.remove(); }
    };
  }
  window.createTradingChartReview = createTradingChartReview;
})();
