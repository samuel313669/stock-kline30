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
  function returnTint(value) {
    if (!Number.isFinite(value) || value === 0) return "var(--panel2)";
    const magnitude = Math.abs(value), opacity = .06 + .34 * magnitude / (magnitude + 10);
    return `rgb(${value > 0 ? "241 107 115" : "69 199 145"} / ${opacity.toFixed(4)})`;
  }
  function createTradingChartReview({ getChartPanel, settingsRoot, getChoices, getWindow, onSelect, onRun, onLocate, onDisplay, onFocusChart, getMarkerStyle = () => "line", onMarkerStyle = () => {} }) {
    let rows = [], selectedId = "", sequence = 0, active = false, running = false, dialogOrigin = null, selectedType = "全部";
    const display = { points: true, returns: true }, storageKey = "kline30.trading-chart.v1";
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved?.version === 1) for (const key of Object.keys(display)) if (typeof saved[key] === "boolean") display[key] = saved[key];
      if (saved?.version === 1 && strategyTypes.includes(saved.type)) selectedType = saved.type;
    } catch { /* Current-page controls remain usable without storage. */ }
    const toolbar = document.createElement("section"); toolbar.className = "trading-chart-review"; toolbar.hidden = true;
    toolbar.setAttribute("aria-label", "K线上的策略与收益");
    toolbar.innerHTML = `<div class="trading-chart-filter-row"><h3>图上策略</h3>${typeControls("筛选图上策略类型")}<button class="btn trading-chart-all" type="button" aria-haspopup="dialog">全部策略</button></div><div class="trading-chart-selector"><div class="trading-chart-strategies indicator-strip" role="tablist" aria-label="查看已运行策略"></div></div><p class="trading-type-note section-note" role="status" aria-live="polite" hidden></p><div class="trading-chart-overview"><div class="trading-chart-metrics"></div><div class="trading-chart-display" role="group" aria-label="策略K线显示"><button class="btn" type="button" data-trading-display="points">B/S买卖点</button><button class="btn" type="button" data-trading-display="returns">收益标注</button></div></div><p class="trading-chart-range section-note" role="status" aria-live="polite"></p>`;
    const strip = toolbar.querySelector(".trading-chart-strategies"), metrics = toolbar.querySelector(".trading-chart-metrics"), rangeNote = toolbar.querySelector(".trading-chart-range");
    const markerControl = document.createElement("label"); markerControl.className = "trading-marker-control";
    markerControl.innerHTML = `<span>全部样式</span><select class="trading-marker-style" aria-label="统一回测事件标记样式">${window.KlineIndicators.markerStyleOptions(true)}</select>`;
    toolbar.querySelector(".trading-chart-display").append(markerControl);
    const classControls = document.createElement("span"); classControls.className = "trading-marker-classes";
    classControls.innerHTML = [["signal", "收盘信号"], ["trade", "成交买卖点"]].map(([kind, label]) => `<label class="trading-marker-control"><span>${label}</span><select class="trading-marker-class-style" data-marker-kind="${kind}" aria-label="回测${label}样式">${window.KlineIndicators.markerStyleOptions()}</select></label>`).join("");
    toolbar.querySelector(".trading-chart-display").append(classControls);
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
    chooser.innerHTML = `<div class="section-heading"><h3 id="trading-review-title">全部策略</h3><button class="btn" type="button" data-review-close aria-label="关闭策略选择">×</button></div>${typeControls("筛选全部策略类型")}<label class="trading-review-search-label">查找策略<input type="search" class="trading-review-search" placeholder="策略名称、版本或日期" aria-label="查找图上策略"></label><div class="trading-review-list"></div><p class="section-note">已运行结果直接查看；未运行策略可运行并查看。切换结果保留K线窗口和右侧草稿。</p>`;
    const snapshot = document.createElement("dialog"); snapshot.className = "trading-review-dialog"; snapshot.setAttribute("aria-labelledby", "trading-snapshot-title");
    snapshot.innerHTML = '<div class="section-heading"><h3 id="trading-snapshot-title">回测参数快照</h3><button class="btn" type="button" data-review-close aria-label="关闭参数快照">×</button></div><div class="trading-review-snapshot"></div>';
    document.body.append(chooser, snapshot);
    const current = () => rows.find(row => row.id === selectedId);
    const matchesType = strategy => selectedType === "全部" || strategyType(strategy) === selectedType;
    function persistDisplay() {
      try { localStorage.setItem(storageKey, JSON.stringify({ version: 1, type: selectedType, ...display })); } catch { /* Keep current-page selection. */ }
    }
    function renderTypes() {
      for (const root of [toolbar, chooser]) for (const button of root.querySelectorAll("[data-strategy-type]")) {
        const type = button.dataset.strategyType;
        button.setAttribute("aria-pressed", String(type === selectedType));
        button.querySelector("small").textContent = rows.filter(row => type === "全部" || strategyType(row.result.strategy) === type).length;
      }
    }
    function revealType() {
      for (const root of [toolbar, chooser]) {
        const filters = root.querySelector(".trading-type-filters"), button = filters.querySelector('[aria-pressed="true"]');
        const area = filters.getBoundingClientRect(), selected = button.getBoundingClientRect();
        if (selected.left < area.left) filters.scrollLeft += selected.left - area.left;
        else if (selected.right > area.right) filters.scrollLeft += selected.right - area.right;
      }
    }
    function filterType(type) {
      if (!strategyTypes.includes(type) || type === selectedType) return;
      selectedType = type; persistDisplay(); strip.scrollLeft = 0; render(); revealType();
    }
    const signature = result => JSON.stringify([result.period, result.start, result.end, result.observedStart, result.observedEnd, result.strategy]);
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
      return row.result.strategy.name + (sameName.length > 1 ? " · 版本" + (sameName.indexOf(row) + 1) : "");
    }
    function tradeStats(summary, compact = false) { return compact ? `${fmt(summary.winRate, "%")} · ${summary.closedTrades}次` : `胜率 ${fmt(summary.winRate, "%")} · 交易 ${summary.closedTrades}次`; }
    function renderWindow() {
      const row = current();
      if (!row) { rangeNote.textContent = running ? "正在计算，完成后显示策略买卖点与收益。" : "选择模板自动回测，或从全部策略运行并查看。"; return; }
      const result = row.result, viewport = getWindow(), dates = [result.start, result.end];
      let trades = result.trades;
      if (viewport) trades = trades.filter(trade => [trade.buyDate, trade.sellDate].some(date => date && date >= viewport.start && date <= viewport.end));
      rangeNote.textContent = `全回测 ${dates.join("—")} · ${parameters.periodNames[result.period]} · ${!result.trades.length ? "本区间无成交" : !trades.length ? "当前窗口无成交" : "当前窗口 " + trades.length + "笔交易"}${running ? " · 正在计算新结果，当前显示已完成回测" : ""}`;
    }
    function render() {
      mount();
      const focusedId = document.activeElement?.dataset.reviewSelect, scroll = strip.scrollLeft, row = current();
      const visible = rows.filter(item => matchesType(item.result.strategy)), tabStop = visible.some(item => item.id === selectedId) ? selectedId : visible[0]?.id;
      renderTypes();
      strip.innerHTML = visible.length ? visible.map(item => `<button class="btn trading-chart-strategy" type="button" role="tab" data-review-select="${item.id}" aria-selected="${item.id === selectedId}" tabindex="${item.id === tabStop ? 0 : -1}" style="--strategy-return-background:${returnTint(item.result.summary.totalReturn)}" title="${esc(strategyType(item.result.strategy) + " · " + item.label + " · " + item.result.start + "—" + item.result.end + " · " + tradeStats(item.result.summary) + "（完整回测区间，仅统计已平仓交易）")}"><span>${esc(title(item))}</span><b class="${direction(item.result.summary.totalReturn)}">${fmt(item.result.summary.totalReturn, "%", true)}</b><small class="trading-chart-trade-stats">${tradeStats(item.result.summary, true)}</small></button>`).join("") : `<span class="trading-chart-empty">${rows.length ? "该类型暂无已运行结果，可从“全部策略”运行并查看。" : "暂无已运行结果"}</span>`;
      const typeNote = toolbar.querySelector(".trading-type-note");
      typeNote.hidden = !row || matchesType(row.result.strategy);
      typeNote.textContent = typeNote.hidden ? "" : `正在查看“${title(row)}”（${strategyType(row.result.strategy)}），不在当前类型筛选内。`;
      strip.scrollLeft = scroll;
      if (focusedId) strip.querySelector(`[data-review-select="${focusedId}"]`)?.focus({ preventScroll: true });
      viewed.querySelector(".trading-viewed-name").textContent = row ? title(row) : "尚未回测";
      viewed.querySelector(".trading-viewed-parameters").disabled = !row;
      const result = row?.result, s = result?.summary;
      metrics.innerHTML = [["总收益", s?.totalReturn, "%", true], ["盈亏", s ? s.equity - result.strategy.capital : null, "元", true], ["最大回撤", s?.maxDrawdown, "%"], ["已平仓", s?.closedTrades, "笔"], ["胜率", s?.winRate, "%"]].map(([label, value, unit, sign]) => `<div><span>${label}</span><strong class="${sign ? direction(value) : ""}">${unit === "笔" && Number.isFinite(value) ? value + unit : fmt(value, unit, sign)}</strong></div>`).join("");
      for (const button of toolbar.querySelectorAll("[data-trading-display]")) button.setAttribute("aria-pressed", String(display[button.dataset.tradingDisplay]));
      renderWindow();
      if (chooser.open) renderChoices();
    }
    function select(id, { scroll = true } = {}) {
      const row = rows.find(item => item.id === id); if (!row) return;
      selectedId = id; onSelect(row.result); render();
      if (scroll) strip.querySelector(`[data-review-select="${id}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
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
      const type = event.target.closest("[data-strategy-type]"); if (type) { filterType(type.dataset.strategyType); return; }
      const button = event.target.closest("[data-trading-display]"); if (!button) return;
      const key = button.dataset.tradingDisplay; display[key] = !display[key];
      persistDisplay();
      render(); onDisplay({ ...display });
    });
    for (const root of [toolbar, chooser]) {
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
      (dialog.querySelector("input") || dialog.querySelector("button"))?.focus({ preventScroll: true });
    }
    for (const dialog of [chooser, snapshot]) {
      dialog.addEventListener("click", event => { if (event.target.closest("[data-review-close]")) dialog.close(); });
      dialog.addEventListener("keydown", event => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); dialog.close(); } });
      dialog.addEventListener("close", () => { if (dialogOrigin?.isConnected) dialogOrigin.focus({ preventScroll: true }); });
    }
    function renderChoices() {
      const query = chooser.querySelector("input").value.trim().toLowerCase(), list = chooser.querySelector(".trading-review-list");
      const cached = rows.filter(row => matchesType(row.result.strategy) && (row.label + " " + title(row) + " " + row.result.start + " " + row.result.end).toLowerCase().includes(query));
      const choices = getChoices().filter(row => matchesType(row.strategy) && row.label.toLowerCase().includes(query) && !rows.some(cached => JSON.stringify(cached.result.strategy) === JSON.stringify(row.strategy)));
      list.innerHTML = '<h4>已运行结果 · ' + cached.length + '</h4>' + cached.map(row => `<div class="trading-review-choice"><div><strong>${esc(title(row))}</strong><span>${esc(row.label)} · ${row.result.start}—${row.result.end}</span><span>${tradeStats(row.result.summary)} · 回撤 ${fmt(row.result.summary.maxDrawdown, "%")}</span></div><b class="${direction(row.result.summary.totalReturn)}">${fmt(row.result.summary.totalReturn, "%", true)}</b><button class="btn" type="button" data-review-select="${row.id}" aria-pressed="${row.id === selectedId}">${row.id === selectedId ? "正在查看" : "查看K线"}</button></div>`).join("")
        + (choices.length ? '<h4>可运行策略</h4>' + choices.map(row => `<div class="trading-review-choice"><div><strong>${esc(row.label)}</strong><span>尚未运行</span></div><button class="btn" type="button" data-review-run="${esc(row.id)}" ${running ? "disabled" : ""}>运行并查看</button></div>`).join("") : "")
        + (!cached.length && !choices.length ? '<p class="section-note">没有匹配的策略。</p>' : "");
    }
    toolbar.querySelector(".trading-chart-all").addEventListener("click", event => { chooser.querySelector("input").value = ""; renderChoices(); open(chooser, event.currentTarget); });
    chooser.querySelector("input").addEventListener("input", renderChoices);
    chooser.addEventListener("click", event => {
      const button = event.target.closest("button"); if (!button) return;
      if (button.dataset.strategyType) { filterType(button.dataset.strategyType); return; }
      if (button.dataset.reviewSelect) { chooser.close(); select(button.dataset.reviewSelect); }
      if (button.dataset.reviewRun && !running) { const row = getChoices().find(row => row.id === button.dataset.reviewRun); if (row) { chooser.close(); onRun(row.strategy); } }
    });
    viewed.querySelector("button").addEventListener("click", event => {
      const row = current(); if (!row) return;
      const result = row.result, strategy = result.strategy, catalog = engine.catalog(strategy, result.period), label = key => catalog.find(item => item.key === key)?.label || key;
      const rule = side => strategy[side].conditions.map(item => `${label(item.left)} ${engine.operators[item.operator]} ${item.right.series ? label(item.right.series) : item.right.value}`).join(strategy[side].mode === "all" ? "；且 " : "；或 ") || "使用退出控制";
      const resolved = result.effectiveParameters || engine.resolveStrategyParameters(strategy.parameters, result.period), groups = [...new Set(catalog.filter(item => engine.usedKeys(strategy).includes(item.key)).map(item => item.group).filter(Boolean))];
      snapshot.querySelector(".trading-review-snapshot").innerHTML = `<h4>${esc(row.label)}</h4><p>${result.start}—${result.end} · ${parameters.periodNames[result.period]}</p><dl><dt>初始资金 / 单次仓位</dt><dd>${fmt(strategy.capital, "元")} / ${fmt(strategy.position, "%")}</dd><dt>每次费率 / 单边滑点</dt><dd>${fmt(strategy.costs.fee, "%")} / ${fmt(strategy.costs.slippage, "%")}</dd><dt>买入条件</dt><dd>${esc(rule("entry"))}</dd><dt>卖出条件</dt><dd>${esc(rule("exit"))}</dd><dt>止盈 / 止损 / 最长持有</dt><dd>${fmt(strategy.risk.takeProfit, "%")} / ${fmt(strategy.risk.stopLoss, "%")} / ${strategy.risk.maxBars ?? "—"}根</dd><dt>量价退出</dt><dd>${esc(["takeEvents", "stopEvents"].map(side => (side === "takeEvents" ? "止盈：" : "止损：") + (strategy.risk[side].types.map(type => engine.volumeEventNames[type]).join("、") || "未启用") + (strategy.risk[side].mode === "all" ? "（全部满足）" : "（任一满足）")).join("；"))}</dd><dt>百分比与量价组合</dt><dd>${strategy.risk.eventRelation === "all" ? "共同触发" : "任一触发"}；均量 ${strategy.risk.volumePeriod}日 / 天地量 ${strategy.risk.volumeRecordPeriod}日；放量 ${strategy.risk.volumeMultiplier}倍 / 缩量 ${strategy.risk.shrinkMultiplier}倍</dd>${Object.values(result.referenceMeta?.sources || {}).map(source => `<dt>参考行情</dt><dd>${esc(source.name || "—")} · ${esc(source.id || "个股日线")} · ${esc(source.signature || "—")}</dd>`).join("")}${groups.map(group => `<dt>${esc(parameters.definitions[group].label)} · ${parameters.periodNames[engine.groupPeriod(group, result.period)] || "不支持"}参数</dt><dd>${esc(parameters.summary(group, resolved[group]))}</dd>`).join("")}</dl><p class="section-note">该快照对应已运行结果，查看不会更改右侧配置。</p>`;
      open(snapshot, event.currentTarget);
    });
    render();
    const typeResize = typeof ResizeObserver === "function" ? new ResizeObserver(revealType) : null;
    if (typeResize) for (const root of [toolbar, chooser]) typeResize.observe(root.querySelector(".trading-type-filters"));
    else window.addEventListener("resize", revealType);
    return {
      setActive(value) { active = value; mount(); if (value) revealType(); else { chooser.close(); snapshot.close(); } },
      setRunning(value) { running = value; renderWindow(); if (chooser.open) renderChoices(); },
      show(result) { selectedId = register(result).id; render(); },
      addResults(values, { prioritize = false } = {}) {
        const added = [...new Set(values.map(row => register(row.result, row.label)))];
        if (prioritize) { const included = new Set(added); rows = [...added, ...rows.filter(row => !included.has(row))]; }
        if (!current() && rows.length) select((rows.find(row => matchesType(row.result.strategy)) || rows[0]).id, { scroll: false }); else render();
      },
      reset() { rows = []; selectedId = ""; chooser.close(); snapshot.close(); render(); },
      syncWindow: renderWindow,
      syncMarkerStyle,
      getDisplay: () => ({ ...display }),
      dispose() { typeResize?.disconnect(); window.removeEventListener("resize", revealType); toolbar.remove(); viewed.remove(); chooser.remove(); snapshot.remove(); }
    };
  }
  window.createTradingChartReview = createTradingChartReview;
})();
