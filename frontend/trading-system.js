/* Strategy editor, cancellable simulation runner, and result review. */
(() => {
  "use strict";
  const engine = window.KlineTradingEngine, parameters = window.KlineIndicatorParameters;
  const storageKey = "kline30.trading-system.v1", clone = value => JSON.parse(JSON.stringify(value));
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (value, suffix = "") => Number.isFinite(value) ? value.toLocaleString("zh-CN", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + suffix : "—";
  const direction = value => value > 0 ? "up" : value < 0 ? "down" : "flat";
  function createTradingSystem({ settingsRoot, resultsRoot, getChartPanel, getChartSettings, getReferenceMarkers = () => [], getChartWindow = () => null, onChartWindowChange, onResult, onLocate, onReturnToChart, onEditRisk, onMarkerStyle = () => {}, request, apiBase = "", getScope, getAdjustment, openStock, onSendComparison, onAddBasket }) {
    const getMarkerStyle = kind => kind ? window.KlineIndicators.markerStyleFor(getChartSettings(), kind) : window.KlineIndicators.sharedMarkerStyle(getChartSettings());
    const shapeMarkup = (shape, style, attributes = "", labels = []) => `<${shape.tag} data-event-style="${style}" ${attributes} ${Object.entries(shape.attrs).map(([key, value]) => `${key}="${esc(value)}"`).join(" ")}/>`
      + labels.filter(Boolean).map(label => `<${label.tag} ${Object.entries(label.attrs).map(([key, value]) => `${key}="${esc(value)}"`).join(" ")}>${esc(label.text)}</${label.tag}>`).join("");
    const eventMarkup = (options, attributes = "", reference = false) => {
      const style = getMarkerStyle(reference ? options.sourceType === "industry" ? "industry" : "index" : "trade");
      const shape = (reference ? window.KlineIndicators.referenceEventShape : window.KlineIndicators.eventShape)(style, options);
      if (!shape) return "";
      return shapeMarkup(shape, style, attributes, [shape.rootMark, shape.labelMark]);
    };
    let draft = engine.template(), records = [], selectedId = "", ranges = {}, context = null, contextKey = "", result = null, active = false;
    let worker = null, runId = 0, running = false, timer = null, resultPage = 0, storageAvailable = true, resultStock = null, pendingSelectionRun = false, pendingBatchRun = false, marketLoading = false;
    let searchOptions = engine.searchDefaults(), optimization = null, optimizationPage = 0, taskMode = null;
    let rejectedPage = 0, rejectionFilter = "all", optimizationGroup = "all";
    const comparisonColors = ["#f5f5f5", "#ffd000", "#c084fc", "#22d3ee", "#fb923c", "#4ade80"];
    let selectedCandidates = new Set(), comparisonRows = [], comparisonSequence = 0, comparisonReading = null, comparisonBenchmarkVisible = true;
    let comparisonWindowBenchmarkVisible = true;
    const comparisonPoints = { buy: true, sell: true };
    let comparisonReferences = true;
    let comparisonWindow = null, comparisonDrag = null, comparisonFrame = null;
    let chartReview = null;
    let referenceController = null, referenceCache = null;
    const requestReference = request || window.KlineRequests.createClient({ base: apiBase }).request;
    function comparisonColor(index) {
      if (index < comparisonColors.length) return comparisonColors[index];
      const extra = index - comparisonColors.length;
      return `hsl(${((12 + extra * 137.508) % 360).toFixed(3)}, 75%, ${60 + (Math.floor(extra / 12) % 3) * 8}%)`;
    }
    function nextComparisonColor() {
      const used = new Set(comparisonRows.map(row => row.color));
      let index = 0;
      while (used.has(comparisonColor(index))) index++;
      return comparisonColor(index);
    }
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved?.version === 1) {
        try { draft = engine.normalizeStrategy(saved.draft); } catch { /* Preserve usable named strategies below. */ }
        try { searchOptions = engine.normalizeSearch(saved.search || {}); } catch { /* Use default search settings. */ }
        for (const side of ["buy", "sell"]) if (typeof saved.comparisonPoints?.[side] === "boolean") comparisonPoints[side] = saved.comparisonPoints[side];
        if (typeof saved.comparisonReferences === "boolean") comparisonReferences = saved.comparisonReferences;
        records = Array.isArray(saved.records) ? saved.records.slice(0, 100).flatMap(record => {
          try { return typeof record.id === "string" ? [{ id: record.id, strategy: engine.normalizeStrategy(record.strategy) }] : []; } catch { return []; }
        }) : [];
        selectedId = records.some(row => row.id === saved.selectedId) ? saved.selectedId : "";
        if (saved.ranges && typeof saved.ranges === "object" && !Array.isArray(saved.ranges)) ranges = Object.fromEntries(Object.entries(saved.ranges).slice(-100).filter(([key, range]) => /^\d{6}:(qfq|hfq|none):(5|15|30|60|120|day|week|month)$/.test(key) && /^\d{4}-\d{2}-\d{2}$/.test(range?.start) && /^\d{4}-\d{2}-\d{2}$/.test(range?.end)));
      }
    } catch { storageAvailable = false; }
    settingsRoot.innerHTML = `<div class="section-heading"><h3>交易策略</h3><span class="badge">简化回测</span></div>
      <div class="trading-editor">
        <div class="trading-actions"><button class="btn trading-run" type="button" aria-keyshortcuts="Control+Enter Meta+Enter">运行回测</button><button class="btn trading-cancel" type="button" hidden>取消</button></div>
        <p class="trading-status section-note" role="status" aria-live="polite">载入股票后即可回测。</p>
        <div class="trading-search-controls"><button class="btn trading-all" type="button" aria-describedby="trading-direction-note">运行所有策略</button><div class="trading-direction-controls"><button class="btn trading-direction" type="button" aria-describedby="trading-direction-note">正反向测试</button><p id="trading-direction-note" class="section-note">运行所有策略默认包含原向与反向</p></div><button class="btn trading-search" type="button">寻找最优策略</button>
          <details class="trading-search-settings"><summary>搜索设置</summary>
            <label>排序目标<select class="trading-search-objective" aria-label="最优策略排序目标">${Object.entries(engine.searchObjectives).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label>
            <label>搜索范围<select class="trading-search-depth" aria-label="策略搜索范围"><option value="tune">均衡搜索 · 整体＋单参数</option><option value="quick">快速比较 · 原参数</option></select></label>
            <p class="section-note">均衡搜索比较原参数、整体周期±25%及单项参数±25%的组合；倍数与比例只参与单项搜索。快速比较只使用原参数。</p>
            <label>最少平仓 / 次<input class="trading-search-minimum" type="number" min="1" max="1000" step="1" aria-label="策略最少平仓次数"></label>
            <label>后段验证行情<select class="trading-search-validation" aria-label="策略验证行情比例"><option value="20">后20%</option><option value="30">后30%</option><option value="40">后40%</option></select></label>
            <label>训练回撤上限 / %<input class="trading-search-drawdown" type="number" min="0.01" max="100" step="0.1" placeholder="不限制" aria-label="策略训练回撤上限"></label>
            <label>止盈止损搜索<select class="trading-search-risk-mode" aria-label="止盈止损搜索方式"><option value="range">分别搜索无条件 / 范围最优</option><option value="current">只用当前退出配置</option></select></label>
            <div class="trading-search-risk-ranges">${[["stopLoss", "止损"], ["takeProfit", "止盈"]].map(([key, name]) => `<fieldset class="trading-risk-range"><legend><label><input class="trading-search-${key}-enabled" type="checkbox" aria-label="搜索${name}范围">${name}范围 / %</label></legend><div>${[["min", "起点"], ["max", "终点"], ["step", "步长"]].map(([field, label]) => `<label>${label}<input class="trading-search-${key}-${field}" type="number" min="0.01" max="${key === "stopLoss" ? "99.99" : "1000"}" step="0.01" aria-label="${name}搜索${label}"></label>`).join("")}</div></fieldset>`).join("")}</div>
            <p class="trading-search-risk-preview section-note" role="status" aria-live="polite"></p>
            <p class="section-note">图上双收益按完整回测区间选优；最少平仓、训练回撤和后段验证仅用于“寻找最优策略”。不使用条件时关闭百分比和量价止盈止损；使用条件时搜索范围内百分比并保留启用侧的量价条件。两份结果保留原卖出规则、最长持有、仓位与成本。</p>
          </details><p class="section-note">比较模板、当前及已保存策略；止盈止损范围可在搜索设置中调整。</p></div>
        <label>常用模板 · ${Object.keys(engine.templateNames).length}种<select class="trading-template" aria-label="交易策略模板"><option value="">选择模板…</option>${Object.entries(engine.templateGroups).map(([name, keys]) => `<optgroup label="${name}">${keys.map(key => `<option value="${key}">${engine.templateNames[key]}</option>`).join("")}</optgroup>`).join("")}</select></label>
        <p class="trading-template-note section-note" aria-live="polite">模板可编辑，周期按日线基准换算。</p>
        <label>已保存策略<select class="trading-saved" aria-label="已保存交易策略"></select></label>
        <label>策略名称<input class="trading-name" maxlength="50" aria-label="策略名称"></label>
        <div class="trading-save-actions"><button class="btn trading-save" type="button">保存</button><button class="btn trading-copy" type="button">另存</button><button class="text-button trading-delete" type="button">删除</button></div>
        <p class="trading-storage section-note" role="status"></p>
        <div class="trading-rules"></div>
        <details class="trading-parameters"><summary>策略指标参数</summary><p class="section-note">独立于图表；周期数按日线基准换算。</p><button class="btn trading-import" type="button">从当前图表导入参数</button><details><summary>策略价格来源</summary><div class="trading-price-source-editor"></div></details><div class="trading-parameter-editor"></div></details>
        <fieldset class="trading-range"><legend>回测日期</legend><label>开始日期<input type="date" class="trading-start" aria-label="回测开始日期"></label><label>结束日期<input type="date" class="trading-end" aria-label="回测结束日期"></label><button class="text-button trading-full-range" type="button">全部已载入行情</button><p class="trading-coverage section-note"></p></fieldset>
        <fieldset><legend>资金与仓位</legend><label>初始资金 / 元<input class="trading-capital" type="number" min="0.01" step="1000" aria-label="回测初始资金"></label><label>单次仓位 / %<input class="trading-position" type="number" min="0.01" max="100" step="1" aria-label="单次仓位百分比"></label></fieldset>
        <fieldset><legend>可选退出控制</legend><label>止损 / %<input class="trading-stopLoss" type="number" min="0.01" max="99.99" step="0.1" placeholder="不启用" aria-label="回测止损百分比"></label><label>止盈 / %<input class="trading-takeProfit" type="number" min="0.01" step="0.1" placeholder="不启用" aria-label="回测止盈百分比"></label><label>最长持有 / 根<input class="trading-maxBars" type="number" min="1" step="1" placeholder="不启用" aria-label="最长持有K线根数"></label></fieldset>
        <p class="section-note">图上“使用最优止盈止损”的百分比取自搜索范围；以上固定百分比用于“只用当前退出配置”的策略搜索。最长持有和以下量价条件沿用当前设置。</p>
        <details class="trading-volume-exits"><summary>量价止盈 / 止损条件</summary><p class="section-note">止盈量价条件在浮动盈利时生效，止损量价条件在浮动亏损时生效；均在次根开盘退出。</p>
          ${[["takeEvents", "止盈"], ["stopEvents", "止损"]].map(([key, label]) => `<fieldset><legend>量价${label}</legend><label>所选量价条件<select class="trading-risk-mode" data-risk-side="${key}" aria-label="量价${label}组合"><option value="any">任一满足</option><option value="all">全部满足</option></select></label><div class="trading-volume-options">${Object.entries(engine.volumeEventNames).map(([type, name]) => `<label><input type="checkbox" class="trading-risk-event" data-risk-side="${key}" value="${type}" aria-label="${label}${name}">${name}</label>`).join("")}</div></fieldset>`).join("")}
          <label>百分比与量价条件<select class="trading-event-relation" aria-label="百分比与量价退出组合"><option value="any">任一触发，可独立启用</option><option value="all">共同触发，须填写百分比</option></select></label>
          <label>均量基准 / 日线根数<input type="number" min="1" max="250" step="1" class="trading-volumePeriod" aria-label="量价均量基准周期"></label>
          <label>天量地量基准 / 日线根数<input type="number" min="1" max="250" step="1" class="trading-volumeRecordPeriod" aria-label="天量地量基准周期"></label>
          <label>放量倍数 / 倍<input type="number" min="1.01" step="0.1" class="trading-volumeMultiplier" aria-label="放量倍数"></label>
          <label>缩量倍数 / 倍<input type="number" min="0.01" max="0.99" step="0.1" class="trading-shrinkMultiplier" aria-label="缩量倍数"></label>
          <p class="trading-volume-note section-note"></p></details>
        <fieldset><legend>模拟成本</legend><label>每次买卖费率 / %<input class="trading-fee" type="number" min="0" max="99" step="0.01" aria-label="回测每次买卖费率"></label><label>单边滑点 / %<input class="trading-slippage" type="number" min="0" max="99" step="0.01" aria-label="回测单边滑点"></label><p class="section-note">模型参数，可按研究需要调整。收盘判断，次根开盘执行；允许小数模拟单位。</p></fieldset>
      </div>`;
    const $ = name => settingsRoot.querySelector(".trading-" + name);
    const editor = settingsRoot.querySelector(".trading-editor");
    const group = (label, nodes, details = false) => {
      const container = document.createElement(details ? "details" : "section");
      container.className = details ? "trading-config-group" : "trading-step";
      const heading = document.createElement(details ? "summary" : "h4"); heading.textContent = label; container.append(heading, ...nodes); return container;
    };
    const fieldsets = [...editor.children].filter(node => node.tagName === "FIELDSET");
    const library = group("策略库与保存", [$("saved").closest("label"), $("name").closest("label"), $("save-actions"), $("storage")], true);
    const choose = group("1 选择策略", [$("template").closest("label"), $("template-note"), library]);
    const datesAndCapital = group("2 回测设置", [$("range"), fieldsets[1]]);
    const rules = group("入场 / 出场条件", [$("rules")], true);
    const risk = group("止盈止损 · 任一触发", [fieldsets[2], $("volume-exits")], true); risk.classList.add("trading-risk-settings");
    const costs = group("手续费 / 滑点", [fieldsets[3]], true);
    const actions = $("actions"), status = $("status"), searchControls = $("search-controls"), parametersGroup = $("parameters");
    parametersGroup.querySelector("summary").textContent = "参数 · 日线基准";
    const jumps = document.createElement("div"); jumps.className = "trading-result-links";
    jumps.innerHTML = '<button type="button" class="text-button" data-trading-jump="results">回测结果</button><button type="button" class="text-button" data-trading-jump="comparison">策略对比</button><button type="button" class="text-button" data-trading-jump="trades">交易记录</button>';
    editor.replaceChildren(choose, datesAndCapital, rules, risk, costs, parametersGroup, actions, searchControls, status, jumps);
    resultsRoot.innerHTML = `<div class="trading-lab-tabs" role="navigation" aria-label="策略实验结果导航"><button type="button" class="btn" data-trading-lab-jump="search">全策略排行</button><button type="button" class="btn" data-trading-lab-jump="comparison">多策略资金对比</button><button type="button" class="btn is-active" data-trading-lab-jump="results">当前策略与逐笔</button><button type="button" class="btn" data-trading-lab-jump="signal-timeline">信号时间线与T+1~T+10</button></div>
      <details class="panel trading-search-results" aria-label="策略比较结果" hidden><summary class="section-heading"><h3 class="trading-search-title">最优策略候选</h3><span class="badge trading-ranking-badge">按训练段排序</span></summary><div class="trading-result-body"><p class="trading-search-note section-note" role="status" aria-live="polite"></p><div class="trading-search-data"></div></div></details>
      <section class="panel trading-comparison" aria-label="多策略回测对比" hidden><div class="section-heading"><h3>多策略对比</h3><div class="trading-result-actions"><button class="btn trading-comparison-export" type="button">导出对比</button><button class="text-button trading-comparison-clear" type="button">清空</button></div></div><div class="trading-result-body"><p class="trading-comparison-note section-note" role="status" aria-live="polite"></p><div class="trading-comparison-data"></div></div></section>
      <section class="panel trading-results" aria-label="交易回测结果"><div class="section-heading"><h3>回测结果</h3><div class="trading-result-actions"><button class="btn trading-add-comparison" type="button" disabled>加入对比</button><button class="btn trading-export" type="button" disabled>导出CSV</button></div></div><div class="trading-result-body"><p class="trading-result-note section-note" role="status">选择模板或已保存策略即自动回测，也可点击“运行回测”重算。</p><div class="trading-result-data" hidden></div></div></section>
      <section class="panel trading-signal-timeline" aria-label="策略信号时间线与T+1至T+10统计"></section>`;
    const dataRoot = resultsRoot.querySelector(".trading-result-data"), resultNote = resultsRoot.querySelector(".trading-result-note"), exportButton = resultsRoot.querySelector(".trading-export");
    const note = message => { $("status").textContent = message; };
    const searchPanel = resultsRoot.querySelector(".trading-search-results"), searchNote = resultsRoot.querySelector(".trading-search-note"), searchData = resultsRoot.querySelector(".trading-search-data");
    const comparisonPanel = resultsRoot.querySelector(".trading-comparison"), comparisonData = resultsRoot.querySelector(".trading-comparison-data"), comparisonNote = resultsRoot.querySelector(".trading-comparison-note"), addComparisonButton = resultsRoot.querySelector(".trading-add-comparison");
    const signalTimelinePanel = resultsRoot.querySelector(".trading-signal-timeline");
    const strategySignals = typeof window.createStrategySignals === "function" ? window.createStrategySignals({
      root: signalTimelinePanel, request: requestReference, getScope, getAdjustment, openStock, onSendComparison, onAddBasket, escapeHTML: esc
    }) : null;
    chartReview = window.createTradingChartReview({ getChartPanel, settingsRoot, getWindow: getChartWindow,
      getBars: () => context?.stock.bars || [],
      getMarkerStyle, onMarkerStyle, onEditRisk,
      getChoices: () => [{ id: "draft", label: "当前草稿 · " + draft.name, strategy: clone(draft) },
        ...Object.entries(engine.templateNames).map(([id, name]) => ({ id: "template-" + id, label: name + " · 模板", strategy: { ...engine.template(id), capital: draft.capital, position: draft.position, costs: clone(draft.costs), risk: clone(draft.risk) } })),
        ...records.map(row => ({ id: row.id, label: row.strategy.name + " · 已保存", strategy: clone(row.strategy) }))],
      onSelect(value) { if (taskMode === "backtest") cancel(false); publishResult(value); },
      onRun(strategy) { cancel(false); draft = clone(strategy); selectedId = ""; renderFields(); persist(); parameterEditor.render(); updateVolumeNote(); run(); },
      onDisplay: display => onResult(active ? result : null, display), onFocusChart: onReturnToChart });
    resultsRoot.querySelector(".trading-results h3").textContent = "策略明细";
    resultsRoot.querySelector(".trading-lab-tabs")?.addEventListener("click", event => {
      const btn = event.target.closest("[data-trading-lab-jump]");
      if (!btn) return;
      for (const tab of resultsRoot.querySelectorAll("[data-trading-lab-jump]")) tab.classList.toggle("is-active", tab === btn);
      const kind = btn.dataset.tradingLabJump;
      const target = kind === "search" ? searchPanel : kind === "comparison" ? comparisonPanel : kind === "signal-timeline" ? signalTimelinePanel : dataRoot.closest(".trading-results");
      if (kind === "search" && !searchPanel.hidden) searchPanel.open = true;
      if (target && !target.hidden) target.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    resultsRoot.append(searchPanel);
    function persist() {
      try {
        localStorage.setItem(storageKey, JSON.stringify({ version: 1, draft, selectedId, records, ranges, search: searchOptions, comparisonPoints, comparisonReferences })); storageAvailable = true;
      } catch { storageAvailable = false; }
      $("storage").textContent = storageAvailable ? "" : "浏览器未能保存设置；当前页仍可使用和导出。";
    }
    function catalog() {
      return engine.catalog({ ...draft, name: draft.name || "策略", capital: 100000, position: 100, costs: { fee: 0, slippage: 0 }, risk: { stopLoss: null, takeProfit: null, maxBars: null },
        entry: { mode: "all", conditions: [{ left: "price:c", operator: "gt", right: { value: 0 } }] }, exit: { mode: "all", conditions: [] } }, context?.period || "30", context?.stock.meta?.basePeriod || context?.period || "30");
    }
    function editorSettings() {
      return { ...window.KlineIndicators.defaults(), ...draft.parameters };
    }
    const priceSourceEditor = window.createPriceSourceEditor({ root: $("price-source-editor"), getSettings: editorSettings,
      onApply(next, message) { draft.parameters.priceSources = next.priceSources; renderRules(); changed(); note(message); return true; }, onStatus: note });
    const parameterEditor = window.createIndicatorParameterEditor({ root: $("parameter-editor"), getSettings: editorSettings, getPeriod: () => context?.period || "30",
      getGroupPeriod: group => engine.groupPeriod(group, context?.period || "30", context?.stock.meta?.basePeriod || context?.period || "30") || "day",
      getGroups: () => active ? [...new Set(catalog().filter(row => engine.usedKeys(draft).includes(row.key)).map(row => row.group).filter(Boolean))] : [],
      onApply(next, message) {
        draft.parameters = { dailyParameters: next.dailyParameters, periodOverrides: next.periodOverrides, priceSources: next.priceSources };
        renderRules(); changed(); note("策略" + message); return true;
      }, onStatus: note });
    function renderSaved() {
      $("saved").innerHTML = '<option value="">当前草稿</option>' + records.map(row => `<option value="${esc(row.id)}">${esc(row.strategy.name)}</option>`).join("");
      $("saved").value = selectedId; $("delete").disabled = !selectedId;
    }
    function renderFields() {
      $("template").value = ""; $("template-note").textContent = "当前：" + draft.name + " · 选择后自动回测";
      $("name").value = draft.name;
      for (const key of ["capital", "position"]) $(key).value = draft[key];
      for (const key of ["fee", "slippage"]) $(key).value = draft.costs[key];
      for (const key of ["stopLoss", "takeProfit", "maxBars"]) $(key).value = draft.risk[key] ?? "";
      for (const key of ["volumePeriod", "volumeRecordPeriod", "volumeMultiplier", "shrinkMultiplier"]) $(key).value = draft.risk[key];
      $("event-relation").value = draft.risk.eventRelation;
      for (const node of settingsRoot.querySelectorAll(".trading-risk-mode")) node.value = draft.risk[node.dataset.riskSide].mode;
      for (const node of settingsRoot.querySelectorAll(".trading-risk-event")) node.checked = draft.risk[node.dataset.riskSide].types.includes(node.value);
      renderSaved(); renderRules(); parameterEditor.discardDrafts();
    }
    function renderRules() {
      priceSourceEditor.render();
      const choices = catalog(), options = key => (choices.some(row => row.key === key) ? "" : `<option value="${esc(key)}">已失效：${esc(key)}</option>`) + choices.map(row => `<option value="${esc(row.key)}" ${row.key === key ? "selected" : ""}>${esc(row.label + (row.unit ? " / " + row.unit : ""))}</option>`).join("");
      $("rules").innerHTML = ["entry", "exit"].map(side => `<fieldset class="trading-rule-group" data-side="${side}"><legend>${side === "entry" ? "买入条件" : "卖出条件"}</legend><label>条件组合<select class="trading-rule-mode" aria-label="${side === "entry" ? "买入" : "卖出"}条件组合"><option value="all" ${draft[side].mode === "all" ? "selected" : ""}>全部满足</option><option value="any" ${draft[side].mode === "any" ? "selected" : ""}>任一满足</option></select></label>
        ${draft[side].conditions.map((row, index) => `<div class="trading-condition" data-condition="${index}"><div class="trading-condition-heading"><b>条件 ${index + 1}</b><button type="button" class="text-button trading-remove-condition" aria-label="删除${side === "entry" ? "买入" : "卖出"}条件${index + 1}">移除</button></div>
          <label>指标<select class="trading-rule-left" aria-label="${side}条件${index + 1}指标">${options(row.left)}</select></label>
          <label>判断<select class="trading-rule-operator" aria-label="${side}条件${index + 1}判断">${Object.entries(engine.operators).map(([key, label]) => `<option value="${key}" ${row.operator === key ? "selected" : ""}>${label}</option>`).join("")}</select></label>
          <label>比较对象<select class="trading-rule-right-type" aria-label="${side}条件${index + 1}比较对象"><option value="series" ${row.right.series ? "selected" : ""}>另一个指标</option><option value="value" ${row.right.series ? "" : "selected"}>数字阈值</option></select></label>
          ${row.right.series ? `<label>比较指标<select class="trading-rule-right" aria-label="${side}条件${index + 1}比较指标">${options(row.right.series)}</select></label>` : `<label>阈值<input class="trading-rule-value" type="number" step="any" value="${esc(row.right.value)}" aria-label="${side}条件${index + 1}阈值"></label>`}</div>`).join("")}
        <button type="button" class="btn trading-add-condition" ${draft[side].conditions.length >= 8 ? "disabled" : ""}>＋ 添加条件</button>${side === "exit" && !draft.exit.conditions.length ? '<p class="section-note">仅使用已启用的退出控制；未启用时持续持有。</p>' : ""}</fieldset>`).join("");
    }
    function changed() {
      cancel(false); invalidateSearch(); persist(); parameterEditor.render(); updateVolumeNote();
      if (result) { resultNote.textContent = "设置已修改；下方仍为上次回测，请重新运行。"; resultsRoot.classList.add("trading-stale"); }
      syncComparisonButtons();
      note("策略已修改，点击运行回测。" );
    }
    function invalidateSearch() {
      const batch = optimization?.kind === "batch";
      optimization = null; selectedCandidates.clear(); searchData.innerHTML = "";
      if (!searchPanel.hidden) searchNote.textContent = batch ? "配置已修改，请重新运行所有策略。" : "配置已修改，请重新寻找最优策略。";
    }
    function renderSearchFields() {
      $("search-objective").value = searchOptions.objective; $("search-depth").value = searchOptions.depth;
      $("search-minimum").value = searchOptions.minimumTrades; $("search-validation").value = searchOptions.validationPercent;
      $("search-drawdown").value = searchOptions.maximumDrawdown ?? "";
      $("search-risk-mode").value = searchOptions.riskMode;
      for (const key of ["stopLoss", "takeProfit"]) {
        $("search-" + key + "-enabled").checked = searchOptions[key + "Range"].enabled;
        for (const field of ["min", "max", "step"]) $("search-" + key + "-" + field).value = searchOptions[key + "Range"][field] ?? "";
      }
      renderRiskSearchPreview();
    }
    function renderRiskSearchPreview() {
      const range = searchOptions.riskMode === "range"; $("search-risk-ranges").hidden = false;
      for (const key of ["stopLoss", "takeProfit"]) for (const field of ["min", "max", "step"]) $("search-" + key + "-" + field).disabled = !searchOptions[key + "Range"].enabled;
      try {
        const count = engine.riskGrid({ ...engine.normalizeRiskOptimization(searchOptions), riskMode: "range" }).length;
        $("search-risk-preview").textContent = `图上策略：不带条件1组＋止盈止损${count}组，按完整区间收益最高选优。` + (range ? "策略搜索也使用此范围。" : "原策略搜索仅使用当前退出配置。") + "步长逐项取值，不补入未落在步长上的终点；最多400种退出组合。";
      } catch (error) { $("search-risk-preview").textContent = error.message; }
    }
    function readSearchFields() {
      searchOptions = { objective: $("search-objective").value, depth: $("search-depth").value,
        minimumTrades: $("search-minimum").value === "" ? null : Number($("search-minimum").value), validationPercent: Number($("search-validation").value),
        maximumDrawdown: $("search-drawdown").value === "" ? null : Number($("search-drawdown").value), riskMode: $("search-risk-mode").value,
        ...Object.fromEntries(["stopLoss", "takeProfit"].map(key => [key + "Range", { enabled: $("search-" + key + "-enabled").checked,
          ...Object.fromEntries(["min", "max", "step"].map(field => [field, $("search-" + key + "-" + field).value === "" ? null : Number($("search-" + key + "-" + field).value)])) }])) };
    }
    const searchFields = ["objective", "depth", "minimum", "validation", "drawdown", "risk-mode", ...["stopLoss", "takeProfit"].flatMap(key => ["enabled", "min", "max", "step"].map(field => key + "-" + field))];
    for (const key of searchFields) $("search-" + key).addEventListener($("search-" + key).tagName === "INPUT" && $("search-" + key).type !== "checkbox" ? "input" : "change", () => {
      readSearchFields(); renderRiskSearchPreview(); if (running) cancel(false); invalidateSearch(); persist();
      if (result) resultsRoot.classList.add("trading-stale");
      syncComparisonButtons();
      note("搜索设置已修改，点击运行回测或运行所有策略更新图上双收益。");
    });
    function readFields() {
      draft.name = $("name").value;
      for (const key of ["capital", "position"]) draft[key] = $(key).value === "" ? null : Number($(key).value);
      for (const key of ["fee", "slippage"]) draft.costs[key] = $(key).value === "" ? null : Number($(key).value);
      for (const key of ["stopLoss", "takeProfit", "maxBars"]) draft.risk[key] = $(key).value === "" ? null : Number($(key).value);
      for (const key of ["volumePeriod", "volumeRecordPeriod", "volumeMultiplier", "shrinkMultiplier"]) draft.risk[key] = $(key).value === "" ? null : Number($(key).value);
      draft.risk.eventRelation = $("event-relation").value;
      for (const key of ["takeEvents", "stopEvents"]) draft.risk[key] = { mode: settingsRoot.querySelector(`.trading-risk-mode[data-risk-side="${key}"]`).value,
        types: [...settingsRoot.querySelectorAll(`.trading-risk-event[data-risk-side="${key}"]:checked`)].map(node => node.value) };
    }
    settingsRoot.addEventListener("input", event => {
      if (event.target.matches(".trading-name, .trading-capital, .trading-position, .trading-fee, .trading-slippage, .trading-stopLoss, .trading-takeProfit, .trading-maxBars, .trading-volumePeriod, .trading-volumeRecordPeriod, .trading-volumeMultiplier, .trading-shrinkMultiplier")) { readFields(); changed(); }
      if (event.target.matches(".trading-rule-value")) {
        const row = event.target.closest("[data-condition]"), side = row.closest("[data-side]").dataset.side;
        draft[side].conditions[Number(row.dataset.condition)].right = { value: event.target.value === "" ? null : Number(event.target.value) }; changed();
      }
    });
    settingsRoot.addEventListener("change", event => {
      if (event.target.matches(".trading-risk-event, .trading-risk-mode, .trading-event-relation")) { readFields(); changed(); }
    });
    $("rules").addEventListener("change", event => {
      const group = event.target.closest("[data-side]"), side = group.dataset.side;
      if (event.target.matches(".trading-rule-mode")) draft[side].mode = event.target.value;
      else {
        const index = Number(event.target.closest("[data-condition]").dataset.condition), row = draft[side].conditions[index];
        if (event.target.matches(".trading-rule-left")) row.left = event.target.value;
        if (event.target.matches(".trading-rule-operator")) row.operator = event.target.value;
        if (event.target.matches(".trading-rule-right")) row.right = { series: event.target.value };
        if (event.target.matches(".trading-rule-right-type")) {
          row.right = event.target.value === "series" ? { series: "price:c" } : { value: 0 };
          renderRules(); $("rules").querySelector(`[data-side="${side}"] [data-condition="${index}"] .trading-rule-right-type`).focus();
        }
      }
      changed();
    });
    $("rules").addEventListener("click", event => {
      const button = event.target.closest("button"); if (!button) return;
      const side = button.closest("[data-side]").dataset.side;
      if (button.matches(".trading-add-condition") && draft[side].conditions.length < 8) draft[side].conditions.push({ left: "price:c", operator: "gt", right: { value: 0 } });
      else if (button.matches(".trading-remove-condition")) draft[side].conditions.splice(Number(button.closest("[data-condition]").dataset.condition), 1);
      else return;
      renderRules(); changed(); $("rules").querySelector(`[data-side="${side}"] .trading-add-condition`).focus();
    });
    $("template").addEventListener("change", event => {
      if (!event.target.value) return;
      const kind = event.target.value;
      draft = engine.template(kind); selectedId = ""; renderFields(); $("template").value = kind; changed(); note("模板已载入，可编辑条件与参数。" );
      $("template-note").textContent = "模板起点：" + engine.templateDescriptions[kind] + " 周期按日线基准换算；条件可修改。";
      runSelection();
    });
    $("saved").addEventListener("change", event => {
      selectedId = event.target.value; const record = records.find(row => row.id === selectedId);
      if (record) draft = clone(record.strategy);
      $("template").value = ""; $("template-note").textContent = "已保存策略使用独立条件与参数，可继续编辑。";
      renderFields(); changed(); note(record ? "策略已恢复。" : "继续编辑当前草稿。");
      if (record) runSelection();
    });
    function runSelection() {
      if (marketLoading || !context?.stock.bars.length) {
        pendingSelectionRun = true; note("策略已选定，行情载入后自动回测。"); return;
      }
      run();
    }
    function save(copy) {
      try {
        readFields(); const strategy = engine.normalizeStrategy(draft);
        if ((copy || !selectedId) && records.length >= 100) throw new Error("已保存100个策略，请先删除不再使用的策略。");
        const id = !copy && selectedId ? selectedId : crypto.randomUUID();
        if (["search", "batch"].includes(taskMode)) cancel(false); invalidateSearch();
        records = [{ id, strategy }, ...records.filter(row => row.id !== id)]; selectedId = id; draft = clone(strategy); renderSaved(); persist(); note(storageAvailable ? "策略已保存。" : "策略保留在当前页，浏览器未能写入存储。");
      } catch (error) { note(error.message); }
    }
    $("save").addEventListener("click", () => save(false)); $("copy").addEventListener("click", () => save(true));
    $("delete").addEventListener("click", () => { if (["search", "batch"].includes(taskMode)) cancel(false); invalidateSearch(); records = records.filter(row => row.id !== selectedId); selectedId = ""; renderSaved(); persist(); note("已删除保存记录，当前草稿保留。" ); });
    $("import").addEventListener("click", () => {
      const source = getChartSettings(); draft.parameters = clone({ dailyParameters: source.dailyParameters, periodOverrides: source.periodOverrides, priceSources: source.priceSources });
      renderRules(); parameterEditor.discardDrafts(); changed(); note("已导入图表参数；后续独立编辑，请核对条件中的周期。" );
    });
    function updateRange() {
      if (!context?.stock.bars.length) { $("start").value = ""; $("end").value = ""; return; }
      const bars = context.stock.bars, { start: min, end: max } = engine.marketRange(bars, context.period);
      const saved = ranges[contextKey], range = saved && saved.start >= min && saved.end <= max && saved.start <= saved.end ? saved : { start: min, end: max };
      ranges[contextKey] = range;
      for (const key of ["start", "end"]) { $(key).min = min; $(key).max = max; $(key).value = range[key]; }
      $("coverage").textContent = `${parameters.periodNames[context.period]} · ${bars.length}根 · ${min}—${max}；缩放和时段显隐不影响回测。`
        + (context.period === "cycle" ? ` 信号按已确认段判断，执行和风控使用${parameters.periodNames[context.stock.meta.basePeriod]}基础K线。` : "");
      updateVolumeNote();
    }
    function updateVolumeNote() {
      settingsRoot.querySelector(".trading-risk-settings > summary").textContent = "止盈止损 · " + (draft.risk.eventRelation === "all" ? "共同触发" : "任一触发");
      const ratio = parameters.ratios[context?.stock.meta?.basePeriod || context?.period || "30"];
      $("volume-note").textContent = `当前周期比较此前${Math.max(1, Math.round(draft.risk.volumePeriod * ratio))}根均量、此前${Math.max(1, Math.round(draft.risk.volumeRecordPeriod * ratio))}根最高/最低量，不含当前根。阴阳按收盘与开盘比较，平盘不计；量能历史不足时不触发。`;
    }
    for (const key of ["start", "end"]) $(key).addEventListener("change", () => { if (contextKey) ranges[contextKey] = { start: $("start").value, end: $("end").value }; clearComparison(); changed(); });
    $("full-range").addEventListener("click", () => { if (!context) return; delete ranges[contextKey]; updateRange(); clearComparison(); changed(); });
    function syncRunButtons() { for (const key of ["run", "search", "all", "direction"]) $(key).disabled = running || marketLoading || !context?.stock.bars.length; $("cancel").hidden = !running; settingsRoot.setAttribute("aria-busy", String(running || marketLoading)); chartReview?.setRunning(running || marketLoading); syncComparisonButtons(); }
    function cancel(announce = true) {
      runId++; referenceController?.abort(); referenceController = null; worker?.terminate(); worker = null; clearTimeout(timer); timer = null;
      const previousMode = taskMode, wasRunning = running || pendingSelectionRun || pendingBatchRun;
      running = false; taskMode = null; pendingSelectionRun = false; pendingBatchRun = false; syncRunButtons();
      if (announce && wasRunning) note(previousMode === "search" ? "策略搜索已取消。" : previousMode === "batch" ? "批量回测已取消。" : previousMode === "compare" ? "策略对比已取消。" : "回测已取消。");
    }
    function launch(input, mode, complete, initialNote) {
      if (input.period === "cycle") { input.baseBars = clone(context.stock.baseBars); input.cycleContext = clone(context.stock.cycleContext); }
      const id = ++runId, frozenContext = context, searching = mode !== "backtest";
      const resultField = mode === "compare" ? "comparison" : searching ? "optimization" : "result";
      persist(); running = true; taskMode = mode; syncRunButtons(); note(initialNote || (mode === "compare" ? "正在计算策略对比…" : searching ? mode === "batch" ? "正在运行所有策略…" : "正在寻找最优策略…" : "正在计算回测…"));
      const receive = message => {
        if (id !== runId || context !== frozenContext) return;
        if (message.progress) {
          const p = message.progress;
          note(searching ? `${p.stage} ${p.processed} / ${p.total} · ${p.candidate}${p.riskTotal ? " · " + p.riskProcessed + "/" + p.riskTotal + "组条件" : p.bars ? " · " + p.bars + "/" + p.totalBars + "根" : ""}` : p.riskTotal ? `止盈止损优选 ${p.riskProcessed} / ${p.riskTotal} 组…` : `正在回测 ${p.processed} / ${p.total} 根…`); return;
        }
        running = false; taskMode = null; worker?.terminate(); worker = null; syncRunButtons();
        if (message.error) { note(message.error); return; }
        complete(message[resultField]);
      };
      const fallback = () => {
        const iterator = engine[({ search: "searchStrategies", batch: "batchStrategies", compare: "compareStrategies" })[mode] || "simulate"](input);
        const advance = () => {
          if (id !== runId) return;
          try {
            const deadline = performance.now() + 8; let step;
            do { step = iterator.next(); } while (!step.done && id === runId && performance.now() < deadline);
            receive(step.done ? { [resultField]: step.value } : { progress: step.value });
            if (!step.done && id === runId) timer = setTimeout(advance, 0);
          } catch (error) { receive({ error: error.message }); }
        };
        timer = setTimeout(advance, 0);
      };
      const execute = () => {
        if (id !== runId || context !== frozenContext) return;
        note(initialNote || (mode === "compare" ? "正在计算策略对比…" : searching ? mode === "batch" ? "正在运行所有策略…" : "正在寻找最优策略…" : "正在计算回测…"));
        if (typeof Worker === "undefined" || location.protocol === "file:") { fallback(); return; }
        try {
          worker = new Worker(apiBase + "/trading-worker.js");
          worker.onmessage = event => { if (event.data.id === id) receive(event.data); };
          worker.onerror = event => { event.preventDefault(); if (id !== runId) return; worker?.terminate(); worker = null; fallback(); };
          worker.postMessage({ id, mode, input });
        } catch { worker?.terminate(); worker = null; fallback(); }
      };
      const needsReferences = ["batch", "search"].includes(mode) || (mode === "compare" ? input.candidates : [{ strategy: input.strategy }]).some(row => engine.referenceRequirements(row.strategy).length);
      if (!needsReferences) { execute(); return; }
      if (referenceCache?.context === frozenContext) { input.referenceData = referenceCache.data; execute(); return; }
      note("正在准备参考行情…");
      const controller = new AbortController(); referenceController = controller;
      const anchor = frozenContext.stock.meta?.factorAnchorDate || input.bars.at(-1).date;
      const query = new URLSearchParams({ year: String(frozenContext.stock.meta?.year || new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric" }).format(new Date())), period: input.cycleContext?.basePeriod || input.period, adjust: frozenContext.adjustment, anchorDate: anchor });
      requestReference("/api/stocks/" + frozenContext.stock.key + "/strategy-context?" + query, { signal: controller.signal }).then(data => {
        if (id !== runId || context !== frozenContext) return;
        if (data.version !== 1 || data.key !== frozenContext.stock.key || data.adjustment !== frozenContext.adjustment || data.anchorDate !== anchor) throw new Error("策略参考行情与当前股票或复权锚点不一致，请刷新重试。");
        if (input.period === "cycle") data.basePeriod = input.cycleContext.basePeriod;
        input.referenceData = data;
        referenceCache = { context: frozenContext, data };
        execute();
      }).catch(error => {
        if (id !== runId || context !== frozenContext) return;
        const value = { bars: [], error: "参考行情准备失败：" + error.message };
        input.referenceData = { stockDaily: value, references: { market: value, industry: value } };
        execute();
      }).finally(() => { if (referenceController === controller) referenceController = null; });
    }
    function run() {
      if (running || marketLoading || !context?.stock.bars.length) return;
      try {
        readFields(); readSearchFields(); const riskOptimization = engine.normalizeRiskOptimization(searchOptions), strategy = engine.normalizeStrategy(draft, riskOptimization);
        const input = clone({ bars: context.stock.bars, strategy, period: context.period, start: $("start").value, end: $("end").value, riskOptimization });
        launch(input, "backtest", value => {
          publishResult(value);
          note(`回测完成：${result.trades.length}笔入场，${result.summary.closedTrades}笔已平仓。${result.summary.unavailable ? "其中" + result.summary.unavailable + "根买入条件预热不足或数据缺失。" : ""}${result.summary.pendingSignals ? "末根信号待执行。" : ""}${result.priceWarnings?.join("；") || ""}`);
        });
      } catch (error) { running = false; syncRunButtons(); note(error.message); }
    }
    function publishResult(value) {
      if (comparisonRows.length && comparisonScope(comparisonRows[0].result) !== comparisonScope(value)) clearComparison();
      result = value; resultStock = { key: context.stock.key, name: context.stock.name, adjustment: context.adjustment, meta: clone(context.stock.meta || {}) }; resultPage = 0;
      resultNote.textContent = `${resultStock.name} · ${parameters.periodNames[result.period]} · ${{ qfq: "前复权", hfq: "后复权", none: "不复权" }[resultStock.adjustment]} · ${result.strategy.name} · ${result.observedStart}—${result.observedEnd}`;
      resultsRoot.classList.remove("trading-stale"); renderResult(); chartReview.show(result); syncComparisonButtons(); if (active) onResult(result, chartReview.getDisplay());
    }
    $("run").addEventListener("click", run); $("cancel").addEventListener("click", () => cancel());
    function search() {
      if (running || marketLoading || !context?.stock.bars.length) return;
      try {
        readFields(); readSearchFields(); const strategy = engine.normalizeStrategy(draft), options = engine.normalizeSearch(searchOptions);
        const input = clone({ bars: context.stock.bars, strategy, saved: records.map(row => row.strategy), period: context.period, start: $("start").value, end: $("end").value, options });
        launch(input, "search", value => {
          optimization = value; optimizationPage = 0; rejectedPage = 0; rejectionFilter = "all"; optimizationGroup = "all"; selectedCandidates.clear(); renderSearchResult();
          searchPanel.open = true;
          note(`搜索完成：比较${value.tested}组，${value.eligible}组满足筛选条件。${value.skipped?.length ? "跳过" + value.skipped.length + "项，原因见结果。" : ""}`);
          if (active) searchPanel.scrollIntoView?.({ behavior: "smooth", block: "start" });
        });
      } catch (error) { note(error.message); }
    }
    $("search").addEventListener("click", search);
    function requestBatchRun() {
      if (running && taskMode === "batch") return;
      cancel(false);
      if (marketLoading || !context?.stock.bars.length) {
        pendingBatchRun = true; note("行情载入后自动运行所有策略。"); return;
      }
      runAllStrategies();
    }
    function runAllStrategies({ directionTest = false } = {}) {
      if (running || marketLoading || !context?.stock.bars.length) return;
      try {
        readFields(); readSearchFields(); const riskOptimization = engine.normalizeRiskOptimization(searchOptions), strategy = engine.normalizeStrategy(draft, riskOptimization);
        const input = clone({ bars: context.stock.bars, strategy, saved: records.map(row => row.strategy), period: context.period, start: $("start").value, end: $("end").value, objective: searchOptions.objective, includeReverse: true, riskOptimization });
        launch(input, "batch", value => {
          optimization = value; optimizationPage = 0; optimizationGroup = "all"; selectedCandidates = new Set(value.rows.map(row => row.id)); renderSearchResult();
          searchPanel.open = false;
          showComparison(value.rows.map(row => ({ id: row.id, label: row.name + " · " + row.source + " · " + row.variant, result: row.result })), { scroll: false, prioritize: true });
          note(`${directionTest ? "正反向测试" : "批量回测"}完成：共${value.tested}组策略（含原向及反向），已显示全部对比结果。${value.directionSkipped?.length ? value.directionSkipped.length + "组没有卖出条件，未进行反向测试，原向结果仍保留。" : ""}${value.skipped?.length ? "跳过" + value.skipped.length + "项，原因见回测结果。" : ""}`);
        }, directionTest ? "正在进行正反向测试…" : "正在运行所有策略（含反向）…");
      } catch (error) { note(error.message); }
    }
    $("all").addEventListener("click", () => runAllStrategies());
    $("direction").addEventListener("click", () => runAllStrategies({ directionTest: true }));
    function riskEffectTable(effect, strategy, scope) {
      const change = (value, unit) => Number.isFinite(value) ? (value > 0 ? "+" : "") + fmt(value, unit) : "—";
      const fields = [["收益率", effect.before.totalReturn, effect.after.totalReturn, effect.change.totalReturn, "%", "个百分点"],
        ["净盈亏", effect.before.equity - strategy.capital, effect.after.equity - strategy.capital, effect.change.profit, "元", "元"],
        ["最大回撤", effect.before.maxDrawdown, effect.after.maxDrawdown, effect.change.maxDrawdown, "%", "个百分点", true],
        ["胜率", effect.before.winRate, effect.after.winRate, effect.change.winRate, "%", "个百分点"],
        ["已平仓", effect.before.closedTrades, effect.after.closedTrades, effect.change.closedTrades, "次", "次"]];
      return `<h5>${scope}</h5><p class="section-note trading-risk-scroll-note">左右滑动查看完整对比 →</p><div class="table-scroll"><table class="trading-risk-effect-table"><thead><tr><th>指标</th><th>关闭止盈止损</th><th>当前启用</th><th>变化</th></tr></thead><tbody>${fields.map(([name, before, after, delta, unit, deltaUnit, lowerBetter]) => `<tr><td>${name}</td><td>${unit === "次" ? before + unit : fmt(before, unit)}</td><td>${unit === "次" ? after + unit : fmt(after, unit)}</td><td class="${name === "已平仓" ? "flat" : direction(lowerBetter ? -delta : delta)}">${unit === "次" ? (delta > 0 ? "+" : "") + delta + unit : change(delta, deltaUnit)}</td></tr>`).join("")}</tbody></table></div><p class="section-note">已成交触发：止损 ${effect.exits.stopLoss}次 · 止盈 ${effect.exits.takeProfit}次。胜率无已平仓样本时显示“—”。</p>`;
    }
    function riskEffectDetails(effects, strategy, full = false, expanded = false) {
      if (!effects) return "";
      const first = full ? effects : effects.train;
      if (!first) return "";
      const configured = first.enabled;
      const description = configured ? `收益变化 ${first.change.totalReturn > 0 ? "+" : ""}${fmt(first.change.totalReturn)}个百分点` : "尚未启用";
      return `<details class="trading-risk-effects" ${expanded && configured ? "open" : ""}><summary>止盈止损效果 · ${description}</summary>${configured ? riskEffectTable(first, strategy, full ? "完整回测区间" : "训练段") + (!full && effects.validation ? riskEffectTable(effects.validation, strategy, "验证段（独立空仓起算）") : "") : '<p class="section-note">当前没有启用百分比或量价止盈止损。配置条件并重新运行后，可查看启用前后的实际效果。</p>'}<p class="section-note">对比沿用相同参数、行情、资金、仓位和成本，保留原卖出条件与最长持有；重新模拟完整交易过程。止盈止损均收盘判断、次根开盘执行。</p><button class="btn" type="button" data-trading-edit-risk>配置止盈止损</button></details>`;
    }
    function candidateParameters(row) {
      const strategy = row.strategy, period = optimization.period, choices = engine.catalog(strategy, period, context?.stock.meta?.basePeriod || period), used = engine.usedKeys(strategy);
      const groups = [...new Set(choices.filter(item => used.includes(item.key)).map(item => item.group).filter(Boolean))], current = engine.resolveStrategyParameters(strategy.parameters, period, context?.stock.meta?.basePeriod || period);
      const name = key => choices.find(item => item.key === key)?.label || key;
      const rule = side => strategy[side].conditions.map(item => `${name(item.left)} ${engine.operators[item.operator]} ${item.right.series ? name(item.right.series) : item.right.value}`).join(strategy[side].mode === "all" ? "；且 " : "；或 ") || "使用退出控制";
      const volumeRules = ["takeEvents", "stopEvents"].map(side => (side === "takeEvents" ? "止盈：" : "止损：") + (strategy.risk[side].types.map(type => engine.volumeEventNames[type]).join(strategy.risk[side].mode === "all" ? "且" : "或") || "未启用")).join("；");
      const volumeSettings = `百分比与量价${strategy.risk.eventRelation === "all" ? "共同" : "任一"}触发；均量${strategy.risk.volumePeriod}日、天量地量${strategy.risk.volumeRecordPeriod}日；放量${strategy.risk.volumeMultiplier}倍、缩量${strategy.risk.shrinkMultiplier}倍（日线基准，按当前周期换算）`;
      return `<details class="trading-candidate-parameters"><summary>展开参数与条件</summary><dl>${groups.map(group => `<dt>${esc(parameters.definitions[group].label)}</dt><dd>日线基准：${esc(parameters.summary(group, strategy.parameters.dailyParameters[group]))}<br>当前周期 · ${parameters.periodNames[engine.groupPeriod(group, period, context?.stock.meta?.basePeriod || period)] || "不支持"}：${esc(parameters.summary(group, current[group]))}${strategy.parameters.periodOverrides[engine.groupPeriod(group, period, context?.stock.meta?.basePeriod || period)]?.[group] ? "（独立覆盖）" : ""}</dd>`).join("")}<dt>价格来源</dt><dd>${esc(engine.catalog(strategy, period, context?.stock.meta?.basePeriod || period).filter(row => engine.usedKeys(strategy).includes(row.key)).map(row => row.label).join("；"))}</dd><dt>买入条件</dt><dd>${esc(rule("entry"))}</dd><dt>卖出条件</dt><dd>${esc(rule("exit"))}</dd><dt>资金 / 仓位 / 成本</dt><dd>${fmt(strategy.capital, "元")} / ${fmt(strategy.position, "%")} / 费率${fmt(strategy.costs.fee, "%")} / 滑点${fmt(strategy.costs.slippage, "%")}</dd><dt>止盈 / 止损 / 最长持有</dt><dd>${fmt(strategy.risk.takeProfit, "%")} / ${fmt(strategy.risk.stopLoss, "%")} / ${strategy.risk.maxBars ?? "—"}根</dd><dt>量价退出</dt><dd>${esc(volumeRules)}<br>${esc(volumeSettings)}</dd></dl></details>${riskEffectDetails(row.result?.riskEffect || row.riskEffect, strategy, Boolean(row.result))}`;
    }
    function renderRejected() {
      const root = searchData.querySelector(".trading-rejected-data"); if (!root || !optimization) return;
      const rows = (optimization.rejected || []).filter(row => (optimizationGroup === "all" || row.riskGroup === optimizationGroup) && (rejectionFilter === "all" || row.rejectionReasons.includes(rejectionFilter)));
      const pages = Math.max(1, Math.ceil(rows.length / 25)); rejectedPage = Math.min(rejectedPage, pages - 1);
      const reasons = row => row.rejectionReasons.map(reason => reason === "trades" ? `平仓${row.train.closedTrades}次，低于${optimization.options.minimumTrades}次`
        : reason === "drawdown" ? `回撤${fmt(row.train.maxDrawdown, "%")}，超过${fmt(optimization.options.maximumDrawdown, "%")}` : `${row.riskGroup ? "组内" : ""}训练排名${row.rank}，未进入前20`).join("；");
      root.innerHTML = `<div class="trading-rejected-controls"><label>原因<select class="trading-rejection-filter" aria-label="未入选参数原因"><option value="all">全部</option><option value="trades">平仓不足</option><option value="drawdown">回撤超限</option><option value="ranking">达标但排名靠后</option></select></label><span class="section-note">共${rows.length}组 · 仅使用训练段数据</span></div><div class="table-scroll"><table class="trading-rejected-table"><thead><tr><th>策略 / 参数</th><th>未入选原因</th><th>训练得分</th><th>训练收益</th><th>最大回撤</th><th>平仓 / 胜率</th><th>操作</th></tr></thead><tbody>${rows.slice(rejectedPage * 25, (rejectedPage + 1) * 25).map(row => `<tr><td><strong>${esc(row.name)}</strong><span>${esc(row.source)} · ${esc(row.variant)}</span><span>${esc(row.parameterSummary)}</span>${candidateParameters(row)}</td><td class="trading-rejection-reason">${esc(reasons(row))}</td><td>${fmt(row.score)}</td><td class="${direction(row.train.totalReturn)}">${fmt(row.train.totalReturn, "%")}</td><td>${fmt(row.train.maxDrawdown, "%")}</td><td>${row.train.closedTrades} / ${fmt(row.train.winRate, "%")}</td><td><button class="btn" type="button" data-trading-candidate="${esc(row.id)}">应用并回测</button></td></tr>`).join("") || '<tr><td colspan="7">没有此类未入选参数。</td></tr>'}</tbody></table></div>${pages > 1 ? `<div class="trading-pagination"><button class="btn" type="button" data-trading-rejected-page="-1" ${rejectedPage === 0 ? "disabled" : ""}>上一页</button><span>${rejectedPage + 1} / ${pages} · 共${rows.length}组</span><button class="btn" type="button" data-trading-rejected-page="1" ${rejectedPage === pages - 1 ? "disabled" : ""}>下一页</button></div>` : ""}`;
      root.querySelector("select").value = rejectionFilter;
    }
    function visibleSearchRows() { return optimization.rows.filter(row => optimizationGroup === "all" || row.riskGroup === optimizationGroup); }
    function searchPages() {
      const entries = visibleSearchRows(), pages = [], paired = optimization.kind === "batch" && optimization.includeReverse;
      for (let i = 0; i < entries.length;) {
        const group = [entries[i++]];
        if (paired) while (i < entries.length && entries[i].pairId === group[0].pairId) group.push(entries[i++]);
        const page = pages.at(-1);
        if (!page || page.length + group.length > 25) pages.push(group);
        else page.push(...group);
      }
      return pages;
    }
    function searchGroupCards(value) {
      if (!value.groups?.length) return "";
      return `<p class="section-note">${value.parameterCombinations}组指标参数 ×（不带条件1组＋止盈止损${value.riskCombinations}组）。两组各保留前20；验证不参与选择。</p><div class="trading-search-best-groups">${value.groups.map(group => {
        const best = value.rows.find(row => row.id === group.bestId);
        return `<section class="trading-search-best" data-risk-group="${group.key}"><h4>${group.name} · 组内最优</h4><p class="section-note">测试${group.tested}组 · ${group.eligible}组达标</p>${best ? `<strong>${esc(best.name)}</strong><span>${esc(best.parameterSummary)}</span><span>${esc(best.riskSummary)}</span><div>训练收益 <b class="${direction(best.train.totalReturn)}">${fmt(best.train.totalReturn, "%")}</b> / 回撤 ${fmt(best.train.maxDrawdown, "%")}<br>验证收益 <b class="${direction(best.validation.totalReturn)}">${fmt(best.validation.totalReturn, "%")}</b> / 回撤 ${fmt(best.validation.maxDrawdown, "%")}</div><button class="btn" type="button" data-trading-candidate="${esc(best.id)}">应用并回测</button>` : '<p class="section-note">此组没有满足筛选条件的参数，可在淘汰明细中查看原因。</p>'}</section>`;
      }).join("")}</div><div class="trading-search-group-filter" role="group" aria-label="最优参数分组">${[{ key: "all", name: "全部候选" }, ...value.groups].map(group => `<button class="btn" type="button" data-trading-search-group="${group.key}" aria-pressed="${optimizationGroup === group.key}">${group.name}</button>`).join("")}</div>`;
    }
    function renderSearchResult() {
      const value = optimization, batch = value.kind === "batch", prefix = batch ? "" : "训练", current = value.baseline;
      const summary = row => batch ? row.full : row.train, baseline = current ? summary(current) : null;
      const entries = visibleSearchRows(), pages = searchPages(), shown = pages[optimizationPage] || [];
      const pageOffset = pages.slice(0, optimizationPage).reduce((total, page) => total + page.length, 0);
      const rejected = (value.rejected || []).filter(row => optimizationGroup === "all" || row.riskGroup === optimizationGroup);
      searchPanel.hidden = false; searchPanel.querySelector(".trading-search-title").textContent = batch ? value.includeReverse ? "策略正反向测试" : "所有策略回测" : "最优策略候选";
      searchPanel.querySelector(".trading-ranking-badge").textContent = batch ? "全区间比较" : "按训练段排序";
      searchNote.textContent = `${context.stock.name} · ${parameters.periodNames[value.period]} · ${{ qfq: "前复权", hfq: "后复权", none: "不复权" }[context.adjustment]} · ${engine.searchObjectives[value.options.objective]} · `
        + (batch ? `共${value.tested}组，${value.start}—${value.end}。` : `比较${value.tested}组，${value.eligible}组达标。训练 ${value.training.start}—${value.training.end}（${value.training.bars}根）；验证 ${value.validation.start}—${value.validation.end}（${value.validation.bars}根）。`);
      searchData.innerHTML = `${searchGroupCards(value)}<div class="trading-comparison-selection"><button class="btn trading-compare-selected" type="button">对比所选</button><button class="text-button trading-select-all" type="button" title="选择全部策略，包含其他页与分组">全选</button><button class="text-button trading-select-leading" type="button">选择前3项</button><button class="text-button trading-unselect" type="button">取消选择</button><span class="trading-selected-count" role="status" aria-live="polite"></span></div><p class="section-note">勾选至少2项可叠加对比完整区间的回测曲线，数量不限，跨页与分组选择保留。</p><p class="section-note">${value.options.objective === "balanced" ? `均衡得分＝${prefix}收益%－${prefix}最大回撤%。` : `仅按所选${prefix}指标排序。`}${batch ? "完整回测所选日期，不应用搜索的交易次数或回撤筛选，零成交策略也显示。" : `后段验证不参与筛选或排名，单独空仓起算，之前行情仅作指标预热。${value.excluded.trades}组平仓不足，${value.excluded.drawdown}组超过回撤上限。`}</p>
        ${value.includeReverse ? `<p class="section-note">按每对中较好的得分排序，原向在前、反向紧邻，同一对不会跨页。反向仅互换买卖条件及组合方式；指标参数、日期、仓位、成本和退出控制与原向相同。均按收盘判断、次根开盘执行，空仓开始。</p>${value.directionSkipped.length ? `<details class="trading-direction-skipped"><summary>无法反向的策略 · ${value.directionSkipped.length}组</summary>${value.directionSkipped.map(row => `<p class="section-note">${esc(row.name)} · ${esc(row.source)}：${esc(row.reason)}</p>`).join("")}</details>` : ""}` : ""}
        ${value.skipped?.length ? `<details class="trading-reference-skipped"><summary>参考行情不足或周期不支持 · ${value.skipped.length}项</summary>${value.skipped.map(row => `<p class="section-note">${esc(row.name)} · ${esc(row.source)}：${esc(row.reason)}</p>`).join("")}</details>` : ""}
        <p class="section-note">${current ? `起始策略（${esc(current.name)}）：${prefix}收益 ${fmt(baseline.totalReturn, "%")} / 回撤 ${fmt(baseline.maxDrawdown, "%")}${batch ? "。" : `；验证收益 ${fmt(current.validation.totalReturn, "%")} / 回撤 ${fmt(current.validation.maxDrawdown, "%")}。`}` : "起始策略因参考行情不足或周期不支持未运行，其余策略结果仍保留。"}</p>
        ${entries.length ? `<div class="table-scroll"><table class="trading-ranking"><thead><tr><th>排名 / 策略</th><th>${value.options.objective === "balanced" ? "均衡得分" : "排序得分"}</th><th>${prefix}收益</th><th>${prefix}回撤</th><th>平仓 / 胜率</th>${batch ? "" : "<th>验证收益</th><th>验证回撤</th><th>验证平仓 / 胜率</th>"}<th>操作</th></tr></thead><tbody>${shown.map((row, i) => {
          const s = summary(row);
          return `<tr><td><label class="trading-ranking-choice"><input type="checkbox" data-trading-compare="${esc(row.id)}" aria-label="对比${esc(row.name + " · " + row.source + " · " + row.variant)}" ${selectedCandidates.has(row.id) ? "checked" : ""}><strong>${row.rank ?? pageOffset + i + 1}. ${esc(row.name)}</strong></label><span>${esc(row.source)} · ${esc(row.variant)}</span><span>${esc(row.parameterSummary)}</span>${candidateParameters(row)}</td><td>${fmt(row.score)}</td><td class="${direction(s.totalReturn)}">${fmt(s.totalReturn, "%")}</td><td>${fmt(s.maxDrawdown, "%")}</td><td>${s.closedTrades} / ${fmt(s.winRate, "%")}</td>${batch ? "" : `<td class="${direction(row.validation.totalReturn)}">${fmt(row.validation.totalReturn, "%")}</td><td>${fmt(row.validation.maxDrawdown, "%")}</td><td>${row.validation.closedTrades} / ${fmt(row.validation.winRate, "%")}</td>`}<td><button class="btn" type="button" data-trading-candidate="${esc(row.id)}">应用并回测</button></td></tr>`;
        }).join("")}</tbody></table></div>${pages.length > 1 ? `<div class="trading-pagination"><button class="btn" type="button" data-trading-ranking-page="-1" ${optimizationPage === 0 ? "disabled" : ""}>上一页</button><span>${optimizationPage + 1} / ${pages.length} · 共${entries.length}组</span><button class="btn" type="button" data-trading-ranking-page="1" ${optimizationPage === pages.length - 1 ? "disabled" : ""}>下一页</button></div>` : ""}` : '<p class="trading-search-empty">没有满足筛选条件的策略。可扩大日期范围、降低最少平仓次数，或放宽回撤上限后重新搜索。</p>'}
        ${!batch ? `<details class="trading-search-rejected"><summary>展开淘汰及未入选参数 · ${rejected.length}组</summary><p class="section-note">包括平仓不足、回撤超限，以及达标但未进入${value.groups?.length ? "组内" : ""}前20的参数。可按原因筛选、展开具体参数；应用后运行完整区间。</p><div class="trading-rejected-data"></div></details>` : ""}
        <p class="section-note">${batch ? "排名反映当前行情区间的历史表现。" : "候选最优仅指所搜索组合的训练表现。"}应用后按完整所选日期回测，参数可继续编辑，也可保存为命名策略。</p>`;
      syncComparisonButtons();
    }
    searchData.addEventListener("change", event => {
      if (event.target.matches(".trading-rejection-filter")) { rejectionFilter = event.target.value; rejectedPage = 0; renderRejected(); return; }
      const input = event.target.closest("[data-trading-compare]"); if (!input || !optimization) return;
      if (taskMode === "compare") cancel(false);
      if (input.checked) selectedCandidates.add(input.dataset.tradingCompare);
      else selectedCandidates.delete(input.dataset.tradingCompare);
      syncComparisonButtons();
    });
    searchData.addEventListener("toggle", event => { if (event.target.matches(".trading-search-rejected") && event.target.open) renderRejected(); }, true);
    searchData.addEventListener("click", event => {
      const button = event.target.closest("button"); if (!button || !optimization) return;
      if (button.dataset.tradingSearchGroup) { optimizationGroup = button.dataset.tradingSearchGroup; optimizationPage = 0; rejectedPage = 0; renderSearchResult(); return; }
      if (button.matches(".trading-compare-selected")) { compareSelected(); return; }
      if (button.matches(".trading-select-all, .trading-select-leading, .trading-unselect")) {
        if (taskMode === "compare") cancel(false);
        const chosen = button.matches(".trading-select-all") ? optimization.rows : button.matches(".trading-select-leading") ? optimization.rows.slice(0, 3) : [];
        selectedCandidates = new Set(chosen.map(row => row.id));
        for (const input of searchData.querySelectorAll("[data-trading-compare]")) input.checked = selectedCandidates.has(input.dataset.tradingCompare);
        syncComparisonButtons(); return;
      }
      if (button.dataset.tradingRankingPage !== undefined) {
        optimizationPage = Math.max(0, Math.min(searchPages().length - 1, optimizationPage + Number(button.dataset.tradingRankingPage)));
        renderSearchResult(); return;
      }
      if (button.dataset.tradingRejectedPage !== undefined) { rejectedPage = Math.max(0, rejectedPage + Number(button.dataset.tradingRejectedPage)); renderRejected(); return; }
      if (!button.dataset.tradingCandidate) return;
      const candidate = [...optimization.rows, ...(optimization.rejected || [])].find(row => row.id === button.dataset.tradingCandidate); if (!candidate) return;
      cancel(false); draft = clone(candidate.strategy); selectedId = ""; renderFields(); persist(); parameterEditor.render(); updateVolumeNote();
      $("template-note").textContent = `${candidate.source} · ${candidate.variant} · ${candidate.parameterSummary}`;
      run();
    });
    function syncComparisonButtons() {
      addComparisonButton.disabled = running || marketLoading || !result || resultsRoot.classList.contains("trading-stale");
      const button = searchData.querySelector(".trading-compare-selected"), count = searchData.querySelector(".trading-selected-count");
      if (button) { button.disabled = running || marketLoading || selectedCandidates.size < 2; button.textContent = `对比所选（${selectedCandidates.size}）`; }
      if (count) count.textContent = `已选${selectedCandidates.size}项`;
      for (const link of settingsRoot.querySelectorAll("[data-trading-jump]")) link.disabled = link.dataset.tradingJump === "comparison" ? !comparisonRows.length : !result;
      const compareLink = dataRoot.querySelector("[data-trading-detail-comparison]"); if (compareLink) compareLink.disabled = !comparisonRows.length;
    }
    const comparisonScope = value => JSON.stringify([value.period, value.start, value.end, value.observedStart, value.observedEnd]);
    function clearComparison() {
      if (taskMode === "compare") cancel(false);
      endComparisonDrag(); cancelAnimationFrame(comparisonFrame); comparisonFrame = null; comparisonWindow = null;
      comparisonRows = []; comparisonReading = null; comparisonBenchmarkVisible = true; comparisonPanel.hidden = true; comparisonData.innerHTML = "";
      comparisonWindowBenchmarkVisible = true;
      syncComparisonButtons();
    }
    function compareSelected() {
      if (running || marketLoading || !context || !optimization) return;
      const candidates = optimization.rows.filter(row => selectedCandidates.has(row.id)).map(row => ({ id: row.id,
        label: row.name + " · " + row.source + " · " + row.variant, strategy: row.strategy }));
      if (candidates.length < 2) return;
      if (optimization.kind === "batch") {
        showComparison(optimization.rows.filter(row => selectedCandidates.has(row.id)).map(row => ({ id: row.id,
          label: row.name + " · " + row.source + " · " + row.variant, result: row.result })));
        note(`对比完成：${comparisonRows.length}个策略，使用相同股票、周期和完整日期范围。`); return;
      }
      const input = clone({ bars: context.stock.bars, candidates, period: context.period, start: optimization.start, end: optimization.end });
      launch(input, "compare", value => {
        showComparison(value.rows); note(`对比完成：${comparisonRows.length}个策略，使用相同股票、周期和完整日期范围。`);
      });
    }
    function showComparison(rows, { scroll = true, prioritize = false } = {}) {
      endComparisonDrag(); comparisonWindow = null;
      comparisonRows = rows.map((row, i) => ({ ...row, color: comparisonColor(i), visible: true })); comparisonReading = null; comparisonBenchmarkVisible = true;
      comparisonWindowBenchmarkVisible = true;
      chartReview.addResults(rows, { prioritize });
      renderComparison();
      if (active && scroll) comparisonPanel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
    addComparisonButton.addEventListener("click", () => {
      if (addComparisonButton.disabled || !result) return;
      const signature = JSON.stringify(result.strategy);
      if (comparisonRows.some(row => JSON.stringify(row.result.strategy) === signature)) { note("该回测结果已在对比中。"); return; }
      if (comparisonRows.length && comparisonScope(comparisonRows[0].result) !== comparisonScope(result)) clearComparison();
      const color = nextComparisonColor();
      const parent = chartReview.getRiskComparison(), riskVariant = parent ? result === parent ? "optimized" : "without" : null;
      comparisonRows.push({ id: "comparison-" + (++comparisonSequence), label: result.strategy.name + (parent ? riskVariant === "without" ? " · 不使用止盈止损" : " · 使用最优止盈止损" : ""), result: clone(result), riskComparison: parent, riskVariant, color, visible: true });
      comparisonReading = null; renderComparison(); note(`已加入对比：${comparisonRows.length}个策略。`);
      if (active) comparisonPanel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    function renderComparison() {
      if (!comparisonRows.length) { clearComparison(); return; }
      const first = comparisonRows[0].result;
      comparisonPanel.hidden = false;
      comparisonNote.textContent = `${context.stock.name} · ${parameters.periodNames[first.period]} · ${{ qfq: "前复权", hfq: "后复权", none: "不复权" }[context.adjustment]} · ${first.observedStart}—${first.observedEnd} · ${comparisonRows.length}个策略。`;
      comparisonData.innerHTML = `${comparisonRows.length === 1 ? '<p class="section-note">再运行一个策略并点击“加入对比”，即可叠加查看。</p>' : ""}
        <div class="trading-comparison-chart"><div class="comparison-manage"><span>${comparisonRows.length}个策略 · 累计收益%</span>${optimization ? '<button type="button" class="text-button" data-comparison-manage>管理策略</button>' : ""}</div><div class="trading-comparison-legend">${comparisonRows.map(row => `<button class="trading-comparison-toggle" type="button" data-comparison-toggle="${esc(row.id)}" aria-pressed="${row.visible}" title="${esc(row.label)}" style="--comparison-color:${row.color}"><i aria-hidden="true"></i><span>${esc(row.riskVariant ? row.label : row.result.strategy.name)}</span><b data-comparison-value="${esc(row.id)}"></b></button>`).join("")}<button type="button" class="trading-comparison-benchmark" data-comparison-benchmark-toggle aria-pressed="${comparisonBenchmarkVisible}" title="${esc(first.strategy.name)}：费率${fmt(first.strategy.costs.fee, "%")}，滑点${fmt(first.strategy.costs.slippage, "%")}"><i aria-hidden="true"></i>持有基准（首项成本） <b data-comparison-benchmark-value></b></button><button type="button" class="trading-comparison-benchmark" data-comparison-window-benchmark-toggle aria-pressed="${comparisonWindowBenchmarkVisible}" title="当前窗口首根开盘满仓买入，使用首项费率和滑点，独立从窗口起点计算收益"><i class="trading-window-benchmark-key" aria-hidden="true"></i>窗口基准（首项成本） <b data-comparison-window-benchmark-value></b></button></div>
        <div class="trading-comparison-point-controls" role="group" aria-label="图形显示设置">${[["buy", "B 买点"], ["sell", "S 卖点"]].map(([side, label]) => `<button class="btn trading-comparison-point-toggle" type="button" data-comparison-points="${side}" aria-pressed="${comparisonPoints[side]}" aria-label="${side === "buy" ? "买点" : "卖点"}">${label}</button>`).join("")}<button class="btn trading-comparison-point-toggle" type="button" data-comparison-references aria-pressed="${comparisonReferences}">指数标记</button><span class="section-note">买卖点沿用策略颜色 · 指数标记与主图筛选同步</span></div>
        <div class="trading-comparison-navigation"><button class="btn" type="button" data-comparison-zoom="in" aria-label="放大对比图">＋</button><button class="btn" type="button" data-comparison-zoom="out" aria-label="缩小对比图">－</button><button class="btn" type="button" data-comparison-reset>全区间</button><button class="btn" type="button" data-comparison-fullscreen ${typeof comparisonPanel.requestFullscreen === "function" ? "" : "disabled"}>全屏</button><span class="section-note" title="Ctrl＋滚轮缩放，左右拖动，双击恢复全部已载入K线">与K线日期同步</span></div>
        <p class="trading-comparison-window section-note" aria-live="off"></p><p class="trading-comparison-reading section-note" aria-live="off"></p><svg class="trading-comparison-curve" tabindex="0" role="img" aria-label="多策略累计收益与买卖点对比图，可缩放和拖动" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"></svg></div>
        <div class="table-scroll"><table class="trading-comparison-table"><thead><tr><th>策略</th><th>收益</th><th>持有基准</th><th>超额收益 / 百分点</th><th>最大回撤</th><th>平仓 / 胜率</th><th>期末权益</th><th>仓位 / 初始资金</th><th>费率 / 滑点</th><th>操作</th></tr></thead><tbody>${comparisonRows.map(row => {
          const value = row.result, s = value.summary, strategy = value.strategy;
          return `<tr><td><span class="trading-comparison-label" style="--comparison-color:${row.color}"><i aria-hidden="true"></i>${esc(row.label)}</span></td><td class="${direction(s.totalReturn)}">${fmt(s.totalReturn, "%")}</td><td class="${direction(s.benchmarkReturn)}">${fmt(s.benchmarkReturn, "%")}</td><td class="${direction(s.excessReturn)}">${fmt(s.excessReturn)}</td><td>${fmt(s.maxDrawdown, "%")}</td><td>${s.closedTrades} / ${fmt(s.winRate, "%")}</td><td>${fmt(s.equity, "元")}</td><td>${fmt(strategy.position, "%")} / ${fmt(strategy.capital, "元")}</td><td>${fmt(strategy.costs.fee, "%")} / ${fmt(strategy.costs.slippage, "%")}</td><td><button class="btn" type="button" data-comparison-view="${esc(row.id)}">查看回测</button><button class="text-button" type="button" data-comparison-remove="${esc(row.id)}" aria-label="移除对比${esc(row.label)}">移除</button></td></tr>`;
        }).join("")}</tbody></table></div><p class="section-note">持有基准为同期满仓持有，表格按各项自身成本计算，两条基准曲线使用首项成本。窗口基准从可见窗口与回测区间交集的首根开盘独立起算；策略曲线及超额收益使用完整回测区间，超额收益单位为百分点。对比保留每次回测的策略与成本快照；切股、切换周期、复权、日期或刷新行情后清空。</p>`;
      renderComparisonCurve();
      syncComparisonButtons();
    }
    settingsRoot.addEventListener("click", event => {
      const jump = event.target.closest("[data-trading-jump]"); if (!jump) return;
      const target = resultsRoot.querySelector(jump.dataset.tradingJump === "comparison" ? ".trading-comparison" : jump.dataset.tradingJump === "trades" ? ".trading-trades" : ".trading-results");
      if (!target || target.hidden) { note("完成回测后即可查看对应结果。"); return; }
      if (jump.dataset.tradingJump === "trades") dataRoot.querySelector('[data-trading-detail="trades"]')?.click();
      target.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    const comparisonReturn = (row, index, key = "equity") => (row.result.curve[index][key] / row.result.strategy.capital - 1) * 100;
    function comparisonTradePoints(shown, viewport, x, y) {
      if (!comparisonPoints.buy && !comparisonPoints.sell) return "";
      const { positions, curvePositions } = viewport, points = [];
      for (const row of shown) for (const trade of row.result.trades) for (const side of ["buy", "sell"]) {
        if (!comparisonPoints[side] || (side === "sell" && trade.status !== "closed")) continue;
        const index = trade[side + "Index"], position = positions.get(index);
        if (position === undefined) continue;
        const curveIndex = curvePositions.get(index); if (curveIndex === undefined) continue;
        const px = x(position + 1), py = y(comparisonReturn(row, curveIndex)), buy = side === "buy";
        const title = `${row.label} · ${buy ? "买入" : "卖出"} · ${trade[side + "Date"]} ${trade[side + "Time"]} · 成交价 ${fmt(trade[side + "Price"])} · 累计收益 ${fmt(comparisonReturn(row, curveIndex), "%")}`;
        points.push(eventMarkup({ x: px, y: py + (buy ? 10 : -10), top: 12, bottom: Number(comparisonData.querySelector(".trading-comparison-curve").getAttribute("viewBox").split(" ")[3]) - 32, color: row.color, up: buy, size: 4, slotWidth: Math.abs(x(2) - x(1)) }, `data-comparison-event="${side}" data-comparison-event-index="${index}"`)
          + `<text class="trading-comparison-trade-point" data-comparison-point="${side}" data-comparison-strategy="${esc(row.id)}" data-comparison-index="${index}" data-comparison-trade="${trade.id}" x="${px}" y="${py}" text-anchor="middle" dominant-baseline="central" fill="${row.color}" stroke="var(--panel)" stroke-width="3" paint-order="stroke" font-size="12" font-weight="bold">${buy ? "B" : "S"}<title>${esc(title)}</title></text>`);
      }
      return points.join("");
    }
    function sharedComparisonWindow() {
      const value = getChartWindow();
      return value && context && value.stockKey === context.stock.key && value.period === context.period ? value : null;
    }
    function comparisonRange() {
      const shared = sharedComparisonWindow();
      if (shared) return { start: shared.startIndex, end: shared.startIndex + shared.count, total: shared.total, minimum: 1 };
      const total = comparisonRows[0]?.result.curve.length || 0;
      return { ...(comparisonWindow || { start: 0, end: total }), total, minimum: Math.min(5, total) };
    }
    // The timeline uses observed Kline bars; backtest curves can cover only part of it.
    function comparisonViewport() {
      const curve = comparisonRows[0].result.curve, shared = sharedComparisonWindow(), range = comparisonRange();
      const rows = shared ? context.stock.bars.flatMap((bar, index) => (context.period === "cycle" ? bar.date + " " + bar.time : bar.date) >= shared.start
        && (context.period === "cycle" ? bar.date + " " + bar.time : bar.date) <= shared.end ? [{ index, date: bar.date, time: bar.time }] : []) : curve.slice(range.start, range.end);
      return { rows, shared, range, positions: new Map(rows.map((bar, i) => [bar.index, i])), curvePositions: new Map(curve.map((bar, i) => [bar.index, i])) };
    }
    function comparisonWindowBenchmark(viewport, value = comparisonRows[0].result) {
      const rows = viewport.rows;
      const isCycle = (value?.period || context?.period) === "cycle";
      return rows.length ? engine.windowBenchmark(value, context?.stock.bars || [], {
        start: isCycle ? rows[0].date + " " + rows[0].time : rows[0].date,
        end: isCycle ? rows.at(-1).date + " " + rows.at(-1).time : rows.at(-1).date,
        firstIndex: rows[0].index, lastIndex: rows.at(-1).index }) : null;
    }
    function comparisonWindowReturn(row, index, benchmark) {
      const point = row.result.curve[index];
      if (!benchmark || !point || point.index < benchmark.firstIndex || point.index > benchmark.lastIndex) return null;
      return ((point.baseClose ?? context.stock.bars[point.index].c) / benchmark.costBasis - 1) * 100;
    }
    function setComparisonWindow(start, count, deferred = false) {
      const { total, minimum } = comparisonRange(); if (!total) return;
      count = Math.min(total, Math.max(minimum, Math.round(count)));
      start = Math.max(0, Math.min(total - count, Math.round(start)));
      if (sharedComparisonWindow() && onChartWindowChange) onChartWindowChange(start, count);
      else comparisonWindow = count === total ? null : { start, end: start + count };
      comparisonReading = null;
      if (!deferred) { renderComparisonCurve(); return; }
      if (comparisonFrame === null) comparisonFrame = requestAnimationFrame(() => { comparisonFrame = null; renderComparisonCurve(); });
    }
    function zoomComparison(factor, anchor = .5, deferred = false) {
      const range = comparisonRange(), count = range.end - range.start;
      const next = Math.max(range.minimum, Math.round(count / factor));
      setComparisonWindow(range.start + Math.round(anchor * count) - Math.round(anchor * next), next, deferred);
    }
    function comparisonReferenceLines(rows, x, height) {
      if (!comparisonReferences || !context) return "";
      const dates = new Map(); rows.forEach((bar, i) => {
        const at = context.period === "cycle" ? bar.date + " " + bar.time : bar.date;
        if (!dates.has(at)) dates.set(at, i);
      });
      const markers = getReferenceMarkers(context, [...dates.keys()]);
      const shapes = markers.flatMap(marker => {
        const position = dates.get(marker.date); if (position === undefined) return [];
        const px = x(position + 1);
        const sourceType = marker.sourceType === "industry" ? "industry" : "index";
        const style = getMarkerStyle(sourceType);
        const shape = window.KlineIndicators.referenceEventShape(style, { x: px, y: 19, top: 12, bottom: height - 32, panelBottom: height - 32,
          boardId: marker.boardId, indexName: marker.indexName, labelLeft: Math.min(x(1), x(rows.length)), labelRight: Math.max(x(1), x(rows.length)),
          change: marker.change, color: marker.color, up: marker.up, sourceType: marker.sourceType, slotWidth: Math.abs(x(2) - x(1)) });
        return shape ? [{ marker, px, sourceType, style, shape }] : [];
      });
      const placedLabels = window.KlineIndicators.layoutReferenceLabels(shapes.filter(item => item.shape.labelMark).map(item => item.shape.labelMark));
      let labelIndex = 0;
      for (const item of shapes) if (item.shape.labelMark) item.labelMark = placedLabels[labelIndex++];
      return ["index", "industry"].map(sourceType => `<g data-comparison-reference-layer="${sourceType}">` + shapes.filter(item => item.sourceType === sourceType).map(item => {
        const { marker, px, style, shape, labelMark } = item;
        const attributes = sourceType === "industry" && ["line", "bar"].includes(style) ? "" : 'stroke-opacity=".75"';
        const label = labelMark && { ...labelMark, attrs: { ...labelMark.attrs, "data-reference-label-date": marker.date } };
        const markup = shapeMarkup(shape, style, attributes, [shape.rootMark, label]);
        return `<g data-comparison-reference-date="${esc(marker.date)}" data-comparison-reference-type="${esc(marker.sourceType)}">${markup}<line x1="${px}" x2="${px}" y1="12" y2="${height - 32}" stroke="transparent" stroke-width="10"><title>${esc(marker.title)}</title></line></g>`;
      }).join("") + "</g>").join("");
    }
    function renderComparisonCurve() {
      const svg = comparisonData.querySelector(".trading-comparison-curve"); if (!svg || !comparisonRows.length) return;
      const first = comparisonRows[0], viewport = comparisonViewport(), { rows, shared, range, positions } = viewport, shown = comparisonRows.filter(row => row.visible);
      if (!rows.length) return;
      const chart = comparisonData.querySelector(".trading-comparison-chart"), full = document.fullscreenElement === chart;
      const width = Math.max(240, Math.round(svg.getBoundingClientRect().width) || 900), height = full ? Math.max(360, chart.clientHeight - (svg.getBoundingClientRect().top - chart.getBoundingClientRect().top) - 24) : window.innerWidth <= 620 ? 420 : 600;
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.style.height = height + "px";
      svg.dataset.windowStart = shared?.labelStart || rows[0].date; svg.dataset.windowEnd = shared?.end || rows.at(-1).date;
      const visible = first.result.curve.flatMap((bar, index) => positions.has(bar.index) ? [{ index, position: positions.get(bar.index) }] : []);
      const windowBenchmark = comparisonWindowBenchmark(viewport);
      let low = 0, high = 0;
      for (const { index } of visible) {
        const values = [...(comparisonBenchmarkVisible ? [comparisonReturn(first, index, "benchmark")] : []),
          ...(comparisonWindowBenchmarkVisible && windowBenchmark ? [comparisonWindowReturn(first, index, windowBenchmark)] : []), ...shown.map(row => comparisonReturn(row, index))];
        for (const value of values) { low = Math.min(low, value); high = Math.max(high, value); }
      }
      if (high === low) { low -= 1; high += 1; }
      const pad = (high - low) * .1 || 1, right = width - 12, x = i => 66 + i / rows.length * (right - 66), y = value => height - 32 - (value - low + pad) / (high - low + pad * 2) * (height - 48);
      const path = (row, key = "equity") => visible.length ? "M" + x(visible[0].position) + "," + y(visible[0].index ? comparisonReturn(row, visible[0].index - 1, key) : 0)
        + visible.map(({ index, position }) => "L" + x(position + 1).toFixed(2) + "," + y(comparisonReturn(row, index, key)).toFixed(2)).join("") : "";
      svg.innerHTML = [low, (low + high) / 2, high].map(value => `<line x1="66" x2="${right}" y1="${y(value)}" y2="${y(value)}" class="grid-line"/><text x="58" y="${y(value) + 3}" text-anchor="end" class="axis-text">${fmt(value, "%")}</text>`).join("")
        + `<line x1="66" x2="${right}" y1="${y(0)}" y2="${y(0)}" class="grid-line" stroke-dasharray="4 4"/>`
        + comparisonReferenceLines(rows, x, height)
        + (comparisonBenchmarkVisible && visible.length ? `<path data-comparison-benchmark-curve d="${path(first, "benchmark")}" fill="none" stroke="#8292a6" stroke-width="1.5" stroke-dasharray="5 4"/>` : "")
        + (comparisonWindowBenchmarkVisible && windowBenchmark && visible.length ? `<path data-comparison-window-benchmark-curve d="M${x(visible[0].position)},${y(0)}${visible.map(({ index, position }) => "L" + x(position + 1).toFixed(2) + "," + y(comparisonWindowReturn(first, index, windowBenchmark)).toFixed(2)).join("")}" fill="none" stroke="#e6a756" stroke-width="1.8" stroke-dasharray="2 4"/>` : "")
        + (visible.length ? shown.map(row => `<path data-comparison-curve="${esc(row.id)}" d="${path(row)}" fill="none" stroke="${row.color}" stroke-width="2"/>`).join("") : `<text x="${(66 + right) / 2}" y="${height / 2}" text-anchor="middle" class="axis-text">当前K线窗口不在回测区间内</text>`)
        + `<g class="trading-comparison-trade-points">${comparisonTradePoints(shown, viewport, x, y)}</g>`
        + `<text x="66" y="${height - 6}" class="axis-text">${esc(svg.dataset.windowStart)}</text><text x="${right}" y="${height - 6}" text-anchor="end" class="axis-text">${esc(svg.dataset.windowEnd)}</text>`
        + `<line class="trading-comparison-cursor" y1="12" y2="${height - 32}" stroke="#8292a6" stroke-dasharray="3 3"/>`;
      comparisonData.querySelector(".trading-comparison-window").textContent = `当前视窗 ${rows.length} / ${shared ? context.stock.bars.length : first.result.curve.length}根 · ${svg.dataset.windowStart}—${svg.dataset.windowEnd}${shared ? " · 与K线同步" : ""}${windowBenchmark ? " · 窗口基准 " + windowBenchmark.start + " " + windowBenchmark.startTime + "—" + windowBenchmark.end + " " + windowBenchmark.endTime + "（" + windowBenchmark.count + "根，独立从窗口开盘起算）" : " · 窗口基准：无可用行情"}`;
      comparisonData.querySelector('[data-comparison-zoom="in"]').disabled = range.end - range.start <= range.minimum;
      comparisonData.querySelector('[data-comparison-zoom="out"]').disabled = range.end - range.start === range.total;
      comparisonData.querySelector("[data-comparison-reset]").disabled = range.end - range.start === range.total;
      comparisonData.querySelector("[data-comparison-fullscreen]").textContent = full ? "退出全屏" : "全屏";
      updateComparisonReading();
    }
    function updateComparisonReading() {
      const svg = comparisonData.querySelector(".trading-comparison-curve"); if (!svg || !comparisonRows.length) return;
      const first = comparisonRows[0], viewport = comparisonViewport(), { rows, positions, curvePositions, range } = viewport, width = Number(svg.getAttribute("viewBox").split(" ")[2]);
      if (!rows.length) return;
      if (!positions.has(comparisonReading)) comparisonReading = null;
      const cursor = svg.querySelector(".trading-comparison-cursor"), cursorX = 66 + ((positions.get(comparisonReading) ?? 0) + 1) / rows.length * (width - 78);
      cursor.setAttribute("visibility", comparisonReading === null ? "hidden" : "visible");
      cursor.setAttribute("x1", cursorX); cursor.setAttribute("x2", cursorX);
      const bar = comparisonReading === null ? rows.at(-1) : rows[positions.get(comparisonReading)], index = curvePositions.get(bar.index);
      comparisonData.querySelector(".trading-comparison-reading").textContent = (comparisonReading === null ? range.end - range.start < range.total ? "视窗末端：" : "期末：" : "游标：") + bar.date + " " + bar.time + (index === undefined ? " · 不在回测区间内" : "");
      for (const row of comparisonRows) comparisonData.querySelector(`[data-comparison-value="${row.id}"]`).textContent = index === undefined ? "—" : fmt(comparisonReturn(row, index), "%");
      comparisonData.querySelector("[data-comparison-benchmark-value]").textContent = index === undefined ? "—" : fmt(comparisonReturn(first, index, "benchmark"), "%");
      comparisonData.querySelector("[data-comparison-window-benchmark-value]").textContent = index === undefined ? "—" : fmt(comparisonWindowReturn(first, index, comparisonWindowBenchmark(viewport)), "%");
    }
    function readComparisonAt(clientX, svg) {
      const bounds = svg.getBoundingClientRect(), { rows } = comparisonViewport(), count = rows.length; if (!count) return;
      const index = rows[Math.max(0, Math.min(count - 1, Math.round((clientX - bounds.left - 66) / (bounds.width - 78) * count) - 1))].index;
      if (index !== comparisonReading) { comparisonReading = index; updateComparisonReading(); }
    }
    comparisonData.addEventListener("pointermove", event => {
      const svg = event.target.closest(".trading-comparison-curve"); if (!svg || !comparisonRows.length) return;
      if (comparisonDrag && comparisonDrag.id === event.pointerId) {
        const drag = comparisonDrag, dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (!drag.active) {
          if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) { endComparisonDrag(); return; }
          if (Math.abs(dx) < 4) return;
          drag.active = true; svg.setPointerCapture?.(event.pointerId); svg.classList.add("dragging");
        }
        event.preventDefault(); setComparisonWindow(drag.start - dx / drag.pixelsPerBar, drag.count, true); return;
      }
      readComparisonAt(event.clientX, svg);
    });
    comparisonData.addEventListener("pointerdown", event => {
      const svg = event.target.closest(".trading-comparison-curve"); if (!svg || event.button !== 0 || !comparisonRows.length) return;
      const range = comparisonRange(); svg.focus({ preventScroll: true });
      comparisonDrag = { id: event.pointerId, svg, x: event.clientX, y: event.clientY, start: range.start, count: range.end - range.start, active: false,
        pixelsPerBar: Math.max(1, (svg.getBoundingClientRect().width - 78) / (range.end - range.start)) };
    });
    function endComparisonDrag(event) {
      const drag = comparisonDrag; if (!drag || event && event.pointerId !== drag.id) return;
      comparisonDrag = null; drag.svg.classList.remove("dragging");
      if (drag.svg.hasPointerCapture?.(drag.id)) drag.svg.releasePointerCapture(drag.id);
    }
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) comparisonData.addEventListener(type, endComparisonDrag);
    comparisonData.addEventListener("wheel", event => {
      const svg = event.target.closest(".trading-comparison-curve"); if (!svg || !comparisonRows.length || !event.deltaY && !event.deltaX) return;
      if (event.deltaY && !event.ctrlKey) return;
      event.preventDefault(); endComparisonDrag();
      const bounds = svg.getBoundingClientRect(), range = comparisonRange(), count = range.end - range.start;
      if (!event.deltaY) { setComparisonWindow(range.start + event.deltaX / Math.max(1, (bounds.width - 78) / count), count, true); return; }
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      const anchor = Math.max(0, Math.min(1, (event.clientX - bounds.left - 66) / (bounds.width - 78)));
      zoomComparison(Math.exp(Math.max(-.6, Math.min(.6, -pixels / 320))), anchor, true); readComparisonAt(event.clientX, svg);
    }, { passive: false });
    comparisonData.addEventListener("dblclick", event => {
      if (event.target.closest(".trading-comparison-curve")) { endComparisonDrag(); setComparisonWindow(0, comparisonRange().total); }
    });
    comparisonData.addEventListener("keydown", event => {
      if (!event.target.closest(".trading-comparison-curve") || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const range = comparisonRange(), count = range.end - range.start, step = Math.max(1, Math.round(count * .1));
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "+", "=", "-"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); endComparisonDrag();
      if (["ArrowUp", "+", "="].includes(event.key)) zoomComparison(1.5);
      else if (["ArrowDown", "-"].includes(event.key)) zoomComparison(1 / 1.5);
      else setComparisonWindow(event.key === "Home" ? 0 : event.key === "End" ? range.total - count : range.start + (event.key === "ArrowLeft" ? -step : step), count);
    });
    comparisonPanel.addEventListener("pointerleave", () => { comparisonReading = null; updateComparisonReading(); });
    comparisonData.addEventListener("click", event => {
      const button = event.target.closest("button"); if (!button) return;
      if (button.hasAttribute("data-comparison-manage")) {
        searchPanel.open = true; searchPanel.scrollIntoView?.({ behavior: "smooth", block: "start" });
        searchData.querySelector(".trading-compare-selected")?.focus({ preventScroll: true }); return;
      }
      if (button.dataset.comparisonZoom) { endComparisonDrag(); zoomComparison(button.dataset.comparisonZoom === "in" ? 1.5 : 1 / 1.5); return; }
      if (button.hasAttribute("data-comparison-reset")) { endComparisonDrag(); setComparisonWindow(0, comparisonRange().total); return; }
      if (button.hasAttribute("data-comparison-fullscreen")) {
        const chart = comparisonData.querySelector(".trading-comparison-chart"); endComparisonDrag();
        const transition = document.fullscreenElement === chart ? document.exitFullscreen() : chart.requestFullscreen();
        transition?.catch(() => note("浏览器暂未允许全屏，可使用缩放按钮查看细节。")); return;
      }
      if (button.dataset.comparisonPoints) {
        const side = button.dataset.comparisonPoints;
        comparisonPoints[side] = !comparisonPoints[side]; button.setAttribute("aria-pressed", String(comparisonPoints[side])); persist(); renderComparisonCurve(); return;
      }
      if (button.hasAttribute("data-comparison-references")) {
        comparisonReferences = !comparisonReferences; button.setAttribute("aria-pressed", String(comparisonReferences)); persist(); renderComparisonCurve(); return;
      }
      if (button.matches("[data-comparison-benchmark-toggle]")) {
        comparisonBenchmarkVisible = !comparisonBenchmarkVisible; button.setAttribute("aria-pressed", String(comparisonBenchmarkVisible)); renderComparisonCurve(); return;
      }
      if (button.matches("[data-comparison-window-benchmark-toggle]")) {
        comparisonWindowBenchmarkVisible = !comparisonWindowBenchmarkVisible; button.setAttribute("aria-pressed", String(comparisonWindowBenchmarkVisible)); renderComparisonCurve(); return;
      }
      const id = button.dataset.comparisonToggle || button.dataset.comparisonView || button.dataset.comparisonRemove;
      const row = comparisonRows.find(value => value.id === id); if (!row) return;
      if (button.dataset.comparisonToggle) {
        row.visible = !row.visible; button.setAttribute("aria-pressed", String(row.visible)); renderComparisonCurve();
      } else if (button.dataset.comparisonRemove) {
        comparisonRows = comparisonRows.filter(value => value !== row); comparisonReading = null; renderComparison();
      } else {
        if (row.riskComparison) chartReview.addResults([{ result: row.riskComparison }]);
        publishResult(row.riskComparison ? row.riskVariant === "without" ? row.riskComparison.riskOptimization.baselineResult : row.riskComparison : row.result); note("已显示“" + row.label + "”的回测详情。");
        if (active) dataRoot.closest(".trading-results").scrollIntoView?.({ behavior: "smooth", block: "start" });
      }
    });
    comparisonPanel.querySelector(".trading-comparison-clear").addEventListener("click", () => { clearComparison(); note("策略对比已清空。"); });
    document.addEventListener("fullscreenchange", renderComparisonCurve);
    function renderSignalWindowStats(stats) {
      if (!stats || !stats.totalSignals) return '<p class="section-note">本次回测没有买入信号，无法统计近10日与 T+1～T+10 涨跌。</p>';
      const horizons = Array.from({ length: 10 }, (_, i) => String(i + 1));
      const fmtCell = entry => !entry ? '<td class="flat">—</td>'
        : entry.status === "pending" ? '<td class="sig-pending">未到期</td>'
          : entry.status !== "valid" || !Number.isFinite(entry.returnPct) ? '<td class="is-missing">—</td>'
            : `<td class="${direction(entry.returnPct)}">${esc((entry.returnPct > 0 ? "+" : "") + entry.returnPct.toFixed(2) + "%")}</td>`;
      const summaryRows = [["近10日 (T-10→T)", stats.summary?.recent10], ...horizons.map(k => [`T+${k}`, stats.summary?.forward?.[k]])];
      return `<div class="table-scroll" tabindex="0"><table class="sig-matrix-table"><thead><tr><th>统计窗口</th><th>有效样本</th><th>未到期 / 缺失</th><th>涨 / 跌 / 平</th><th>上涨占比</th><th>平均涨跌</th><th>中位涨跌</th></tr></thead><tbody>${summaryRows.map(([label, row]) => {
        const s = row || { valid: 0, pending: 0, missing: 0, up: 0, down: 0, flat: 0, upRate: null, mean: null, median: null };
        return `<tr><td><strong>${esc(label)}</strong></td><td class="mono">${s.valid}</td><td class="mono">${s.pending} / ${s.missing}</td><td class="mono"><span class="up">${s.up}</span> / <span class="down">${s.down}</span> / ${s.flat}</td><td class="mono">${Number.isFinite(s.upRate) ? s.upRate.toFixed(1) + "%" : "—"}</td><td class="mono ${direction(s.mean)}">${fmt(s.mean, "%")}</td><td class="mono ${direction(s.median)}">${fmt(s.median, "%")}</td></tr>`;
      }).join("")}</tbody></table></div>
      <div class="trading-curve-heading"><h4>逐次买入信号涨跌明细 · 共 ${stats.totalSignals} 次</h4><span>点击信号日期定位K线</span></div>
      <div class="table-scroll" tabindex="0"><table class="sig-events-table"><thead><tr><th>信号日期</th><th>收盘价</th><th>近10日</th>${horizons.map(k => `<th>T+${k}</th>`).join("")}</tr></thead><tbody>${stats.rows.map(row => `<tr><td><button class="text-button" type="button" data-trading-index="${row.index}">${esc(row.date)} ${esc(row.time)}</button></td><td class="mono">${fmt(row.close)}</td>${fmtCell(row.recent10)}${horizons.map(k => fmtCell(row.forward?.[k])).join("")}</tr>`).join("")}</tbody></table></div>`;
    }
    function renderResult() {
      if (!result) return;
      dataRoot.hidden = false; exportButton.disabled = false;
      const s = result.summary;
      const metrics = [["总收益", fmt(s.totalReturn, "%"), s.totalReturn], ["持有基准", fmt(s.benchmarkReturn, "%"), s.benchmarkReturn], ["超额收益", fmt(s.excessReturn, "百分点"), s.excessReturn], ["最大回撤", fmt(s.maxDrawdown, "%")], ["已平仓 / 胜率", s.closedTrades + "笔 / " + fmt(s.winRate, "%")], ["期末仓位", fmt(s.position, "%")], ["浮动盈亏", fmt(s.floatingProfit, "元"), s.floatingProfit]];
      const totalTradesCount = Array.isArray(result.trades) ? result.trades.length : s.closedTrades;
      const kpiCards = [
        ["策略总收益", fmt(s.totalReturn, "%"), direction(s.totalReturn), "含费率与滑点"],
        ["相对持有超额", fmt(s.excessReturn, ""), direction(s.excessReturn), `百分点 · 基准 ${fmt(s.benchmarkReturn, "%")}`],
        ["最大回撤", fmt(s.maxDrawdown, "%"), Number.isFinite(s.maxDrawdown) && s.maxDrawdown > 0 ? "down" : "flat", "策略闭环最大回撤"],
        ["交易胜率", fmt(s.winRate, "%"), Number.isFinite(s.winRate) ? (s.winRate >= 50 ? "up" : "down") : "flat", `已平仓 ${s.closedTrades ?? "—"} 笔`],
        ["平仓 / 总笔数", `${s.closedTrades ?? "—"} / ${totalTradesCount ?? "—"}`, "flat", "累计执行交易"],
        ["期末仓位", fmt(s.position, "%"), "flat", `浮动盈亏 ${fmt(s.floatingProfit, "元")}`]
      ];
      dataRoot.innerHTML = `<div class="trading-kpi-grid" aria-label="策略核心绩效">${kpiCards.map(([title, val, cls, sub]) => `<div class="trading-kpi-card"><span>${title}</span><strong class="mono ${cls}">${val}</strong><small>${sub}</small></div>`).join("")}</div>
        ${riskEffectDetails(result.riskEffect, result.strategy, true, true)}<div class="trading-detail-tabs" role="tablist" aria-label="策略结果详情"><button class="btn" role="tab" type="button" data-trading-detail="trades" aria-selected="true" tabindex="0">交易记录</button><button class="btn" role="tab" type="button" data-trading-detail="curve" aria-selected="false" tabindex="-1">收益曲线</button><button class="btn" role="tab" type="button" data-trading-detail="summary" aria-selected="false" tabindex="-1">完整统计</button><button class="btn" role="tab" type="button" data-trading-detail="signal-returns" aria-selected="false" tabindex="-1">信号涨跌 (近10日/T+1~10)</button><button class="text-button" type="button" data-trading-detail-comparison ${comparisonRows.length ? "" : "disabled"}>查看多策略对比</button></div>
        <section data-trading-detail-panel="summary" role="tabpanel" aria-label="完整统计" hidden><div class="trading-metrics">${metrics.map(([name, value, sign]) => `<div><span>${name}</span><strong class="${direction(sign)}">${value}</strong></div>`).join("")}</div><p class="section-note">持有基准在区间首根开盘满仓买入，计入本次费率和滑点，期末按收盘价计值；超额收益为策略收益减基准收益，单位为百分点。</p></section>
        <section data-trading-detail-panel="signal-returns" role="tabpanel" aria-label="信号涨跌统计" hidden>${renderSignalWindowStats(result.signalWindowStats)}</section>
        <section data-trading-detail-panel="curve" role="tabpanel" aria-label="收益曲线" hidden><div class="trading-curve-heading"><h4>资金曲线</h4><span class="trading-curve-key">白：策略 · 黄：同期满仓持有</span></div><svg class="trading-equity" viewBox="0 0 900 200" role="img" aria-label="策略与同期持有资金曲线"></svg>
        <p class="section-note">期末权益 ${fmt(s.equity)}元；未平仓按末根收盘计价。收盘判断、次根开盘执行，不强制期末卖出；未平仓不计胜率。</p>
        </section><section data-trading-detail-panel="trades" role="tabpanel" aria-label="交易记录"><div class="trading-curve-heading"><h4>交易记录</h4><span>点击买卖日期定位K线</span></div><div class="table-scroll"><table class="trading-trades"><thead><tr><th>买入</th><th>卖出 / 状态</th><th>入场价</th><th>出场价</th><th>净盈亏 / 元</th><th>收益</th><th>持有 / 根</th><th>退出原因</th></tr></thead><tbody></tbody></table></div><div class="trading-pagination"><button class="btn trading-result-prev" type="button">上一页</button><span class="trading-result-page"></span><button class="btn trading-result-next" type="button">下一页</button></div>
        <p class="section-note trading-model-note">简化收益模型，允许小数模拟单位；不模拟整手、T+1、涨跌停及盘口成交。${["week", "month"].includes(result.period) ? "周/月线按已观察日线汇总，当前周期继续更新，末根信号不提前成交。" : ""}</p></section>`;
      renderCurve(); renderTrades();
    }
    function renderCurve() {
      const svg = dataRoot.querySelector(".trading-equity"), rows = result.curve;
      const width = Math.max(240, Math.round(svg.getBoundingClientRect().width) || 900), height = window.innerWidth <= 620 ? 180 : 200;
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.style.height = height + "px";
      const initial = result.strategy.capital, values = [initial, ...rows.flatMap(row => [row.equity, row.benchmark])], low = Math.min(...values), high = Math.max(...values), pad = (high - low) * .1 || initial * .01;
      const right = width - 10, y = value => height - 30 - (value - low + pad) / (high - low + pad * 2) * (height - 45), x = i => 78 + i / rows.length * (right - 78);
      const path = key => "M" + x(0) + "," + y(initial) + rows.map((row, i) => "L" + x(i + 1).toFixed(2) + "," + y(row[key]).toFixed(2)).join("");
      svg.innerHTML = [low, (low + high) / 2, high].map(value => `<line x1="78" x2="${right}" y1="${y(value)}" y2="${y(value)}" class="grid-line"/><text x="70" y="${y(value) + 3}" text-anchor="end" class="axis-text">${fmt(value)}</text>`).join("")
        + `<path d="${path("benchmark")}" fill="none" stroke="#ffd000" stroke-width="1.6"/><path d="${path("equity")}" fill="none" stroke="#f5f5f5" stroke-width="2"/><text x="78" y="${height - 5}" class="axis-text">${esc(rows[0].date)}</text><text x="${right}" y="${height - 5}" text-anchor="end" class="axis-text">${esc(rows.at(-1).date)}</text>`;
    }
    const curveObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (active && result && !dataRoot.hidden) renderCurve();
      if (active && comparisonRows.length && !comparisonPanel.hidden) renderComparisonCurve();
    });
    curveObserver?.observe(dataRoot);
    curveObserver?.observe(comparisonData);
    function renderTrades() {
      const rows = result.trades.slice(resultPage * 25, (resultPage + 1) * 25);
      dataRoot.querySelector(".trading-trades tbody").innerHTML = rows.length ? rows.map(row => `<tr><td><button class="text-button" type="button" data-trading-index="${row.buyIndex}">${esc(row.buyDate)}<br>${esc(row.buyTime)}</button></td><td>${row.status === "closed" ? `<button class="text-button" type="button" data-trading-index="${row.sellIndex}">${esc(row.sellDate)}<br>${esc(row.sellTime)}</button>` : '<span class="badge">持仓中</span>'}</td><td>${fmt(row.buyPrice)}</td><td>${fmt(row.sellPrice)}</td><td class="${direction(row.netProfit)}">${fmt(row.netProfit)}</td><td class="${direction(row.returnPct)}">${fmt(row.returnPct, "%")}</td><td>${row.holdBars}</td><td>${esc(row.reason || "未平仓")}</td></tr>`).join("") : '<tr><td colspan="8">本次没有成交；可调整条件、参数或日期范围。</td></tr>';
      dataRoot.querySelector(".trading-result-prev").disabled = resultPage === 0;
      dataRoot.querySelector(".trading-result-next").disabled = (resultPage + 1) * 25 >= result.trades.length;
      dataRoot.querySelector(".trading-result-page").textContent = `${resultPage + 1} / ${Math.max(1, Math.ceil(result.trades.length / 25))} · 共${result.trades.length}笔`;
    }
    resultsRoot.addEventListener("click", event => {
      if (event.target.closest("[data-trading-edit-risk]")) { onEditRisk?.(); return; }
      const button = event.target.closest("button"); if (!button || !result) return;
      if (button.dataset.tradingDetail) {
        for (const tab of dataRoot.querySelectorAll("[data-trading-detail]")) { const selected = tab === button; tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1; }
        for (const panel of dataRoot.querySelectorAll("[data-trading-detail-panel]")) panel.hidden = panel.dataset.tradingDetailPanel !== button.dataset.tradingDetail;
        if (button.dataset.tradingDetail === "curve") renderCurve();
      }
      if (button.hasAttribute("data-trading-detail-comparison")) comparisonPanel.scrollIntoView?.({ behavior: "smooth", block: "start" });
      if (button.dataset.tradingIndex !== undefined) { onLocate(Number(button.dataset.tradingIndex)); onReturnToChart(); }
      if (button.matches(".trading-result-prev")) { resultPage = Math.max(0, resultPage - 1); renderTrades(); }
      if (button.matches(".trading-result-next")) { resultPage++; renderTrades(); }
    });
    dataRoot.addEventListener("keydown", event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.target.matches("[data-trading-detail]")) return;
      const tabs = [...dataRoot.querySelectorAll("[data-trading-detail]")], index = tabs.indexOf(event.target);
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
      tabs[next].click(); tabs[next].focus({ preventScroll: true });
    });
    exportButton.addEventListener("click", () => {
      if (!result) return;
      const cell = value => { let text = String(value ?? ""); if (/^[=+@\-]/.test(text) && !Number.isFinite(value)) text = "'" + text; return '"' + text.replaceAll('"', '""') + '"'; };
      const viewport = getChartWindow(), benchmark = engine.windowBenchmark(result, context?.stock.bars || [], viewport), performance = engine.windowPerformance(result, viewport);
      const rows = [["股票", resultStock.name, "代码", resultStock.key], ["策略", result.strategy.name, "周期", parameters.periodNames[result.period], "复权", resultStock.adjustment],
        ["观测开始", result.observedStart, "观测结束", result.observedEnd], ["初始资金", result.strategy.capital, "仓位%", result.strategy.position, "费率%", result.strategy.costs.fee, "滑点%", result.strategy.costs.slippage],
        ["总收益%", result.summary.totalReturn, "持有基准收益%", result.summary.benchmarkReturn, "超额收益（百分点）", result.summary.excessReturn, "最大回撤%", result.summary.maxDrawdown],
        ["窗口基准开始", benchmark ? benchmark.start + " " + benchmark.startTime : "", "窗口基准结束", benchmark ? benchmark.end + " " + benchmark.endTime : ""],
        ["窗口收益%", performance?.returnPct, "窗口基准收益%", benchmark?.returnPct, "窗口实际根数", benchmark?.count],
        ["窗口起始权益", performance?.startEquity, "窗口期末权益", performance?.endEquity],
        ["规则与参数", JSON.stringify(result.strategy)], ["数据状态", JSON.stringify(resultStock.meta)], [], ["买入日期", "买入时间", "卖出日期", "卖出时间", "状态", "入场价", "出场价", "净盈亏", "收益%", "持有根数", "退出原因"]];
      const optimized = chartReview.getRiskComparison();
      if (optimized) rows.splice(10, 0,
        ["不使用止盈止损收益%", optimized.riskOptimization.baselineResult.summary.totalReturn, "使用最优止盈止损收益%", optimized.summary.totalReturn],
        ["最优止盈%", optimized.strategy.risk.takeProfit, "最优止损%", optimized.strategy.risk.stopLoss, "当前查看", result === optimized ? "使用最优止盈止损" : "不使用止盈止损"],
        ["止盈止损搜索范围", JSON.stringify({ stopLossRange: optimized.riskOptimization.stopLossRange, takeProfitRange: optimized.riskOptimization.takeProfitRange }), "搜索组合数", optimized.riskOptimization.tested, "最优标准", "完整区间收益最高"]);
      rows.push(...result.trades.map(row => [row.buyDate, row.buyTime, row.sellDate, row.sellTime, row.status === "closed" ? "已平仓" : "持仓中", row.buyPrice, row.sellPrice, row.netProfit, row.returnPct, row.holdBars, row.reason]));
      if (result.riskEffect) { const effect = result.riskEffect; rows.push([], ["止盈止损效果", effect.enabled ? "已启用" : "未启用"], ["指标", "关闭止盈止损", "当前设置", "变化"], ...["totalReturn", "maxDrawdown", "winRate", "closedTrades"].map(key => [({ totalReturn: "收益率%", maxDrawdown: "最大回撤%", winRate: "胜率%", closedTrades: "平仓次数" })[key], effect.before[key], effect.after[key], effect.change[key]]), ["止损触发次数", effect.exits.stopLoss, "止盈触发次数", effect.exits.takeProfit]); }
      rows.push([], ["日期", "时间", "策略权益", "持有基准权益", "仓位%"], ...result.curve.map(row => [row.date, row.time, row.equity, row.benchmark, row.position]));
      const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map(row => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a"); link.href = url; link.download = `kline30-trading-${resultStock.key}-${result.end}.csv`; document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    });
    comparisonPanel.querySelector(".trading-comparison-export").addEventListener("click", () => {
      if (!comparisonRows.length) return;
      const first = comparisonRows[0].result, cell = value => {
        let text = String(value ?? ""); if (/^[=+@\-]/.test(text) && !Number.isFinite(value)) text = "'" + text;
        return '"' + text.replaceAll('"', '""') + '"';
      };
      const viewport = comparisonViewport(), benchmark = comparisonWindowBenchmark(viewport);
      const rows = [["股票", context.stock.name, "代码", context.stock.key, "周期", parameters.periodNames[first.period], "复权", context.adjustment],
        ["观测开始", first.observedStart, "观测结束", first.observedEnd],
        ["窗口基准开始", benchmark ? benchmark.start + " " + benchmark.startTime : "", "窗口基准结束", benchmark ? benchmark.end + " " + benchmark.endTime : ""],
        ["策略", "收益%", "持有基准收益%", "超额收益（百分点）", "窗口收益%", "窗口基准收益%", "最大回撤%", "平仓次数", "胜率%", "期末权益", "初始资金", "仓位%", "费率%", "滑点%", "规则与参数", "不使用止盈止损收益%", "使用最优止盈止损收益%", "最优止盈%", "最优止损%", "止盈止损搜索范围", "搜索组合数", "最优标准"]];
      rows.push(...comparisonRows.map(row => { const s = row.result.summary, strategy = row.result.strategy;
        const baseline = comparisonWindowBenchmark(viewport, row.result), performance = baseline ? engine.windowPerformance(row.result, baseline) : null;
        const parent = row.riskComparison || (row.result.riskOptimization ? row.result : null), options = parent?.riskOptimization;
        return [row.label, s.totalReturn, s.benchmarkReturn, s.excessReturn, performance?.returnPct, baseline?.returnPct, s.maxDrawdown, s.closedTrades, s.winRate, s.equity, strategy.capital, strategy.position, strategy.costs.fee, strategy.costs.slippage, JSON.stringify(strategy), options?.baselineResult.summary.totalReturn, parent?.summary.totalReturn, parent?.strategy.risk.takeProfit, parent?.strategy.risk.stopLoss, options ? JSON.stringify({ stopLossRange: options.stopLossRange, takeProfitRange: options.takeProfitRange }) : "", options?.tested, options ? "完整区间收益最高" : ""]; }));
      rows.push([], ["日期", "时间", ...comparisonRows.map(row => row.label + "累计收益%"), "持有基准累计收益%（首项成本）", "窗口基准累计收益%（首项成本）"]);
      rows.push(...first.curve.map((bar, i) => [bar.date, bar.time, ...comparisonRows.map(row => comparisonReturn(row, i)), comparisonReturn(comparisonRows[0], i, "benchmark"), comparisonWindowReturn(comparisonRows[0], i, benchmark)]));
      const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map(row => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a"); link.href = url; link.download = `kline30-comparison-${context.stock.key}-${first.end}.csv`; document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    });
    renderFields(); renderSearchFields(); syncRunButtons(); if (!storageAvailable) $("storage").textContent = "浏览器存储不可用，设置暂存在当前页。";
    return {
      activate(value, { runAll = false } = {}) {
        active = value; resultsRoot.hidden = !value; settingsRoot.hidden = !value; parameterEditor.render(); chartReview.setActive(value); onResult(value ? result : null, chartReview.getDisplay());
        if (!value) { pendingBatchRun = false; strategySignals?.deactivate(); }
        else { strategySignals?.syncAdjustment?.(); if (runAll) requestBatchRun(); }
      },
      setContext(value, { runAll = false } = {}) {
        marketLoading = false;
        if (context === value) return;
        const runWhenReady = pendingSelectionRun, batchWhenReady = active && (runAll || pendingBatchRun);
        cancel(false); pendingSelectionRun = runWhenReady; context = value; contextKey = value ? value.stock.key + ":" + value.adjustment + ":" + value.period + (value.period === "cycle" ? ":" + JSON.stringify(value.stock.cycleContext) : "") : ""; result = null; resultStock = null;
        optimization = null; searchPanel.hidden = true; searchData.innerHTML = "";
        selectedCandidates.clear(); clearComparison();
        chartReview.reset();
        dataRoot.hidden = true; exportButton.disabled = true; resultNote.textContent = "选择模板或已保存策略即自动回测，也可点击“运行回测”重算。"; resultsRoot.classList.remove("trading-stale"); onResult(null);
        updateRange(); renderRules(); parameterEditor.render(); syncRunButtons(); note(value?.stock.bars.length ? "行情已载入，点击运行回测。" : "载入股票后即可回测。");
        if (batchWhenReady) {
          pendingSelectionRun = false;
          if (value?.stock.bars.length) runAllStrategies();
          else { pendingBatchRun = true; note("行情载入后自动运行所有策略。"); }
        }
        else if (pendingSelectionRun) {
          if (value?.stock.bars.length) { pendingSelectionRun = false; run(); }
          else note("策略已选定，行情载入后自动回测。");
        }
      },
      setLoading(value) {
        const previous = marketLoading; marketLoading = value;
        if (value) {
          const pending = pendingSelectionRun, pendingBatch = pendingBatchRun;
          cancel(false); pendingSelectionRun = pending; pendingBatchRun = pendingBatch;
          note(pendingBatchRun ? "正在加载行情，载入后自动运行所有策略。" : "正在切换行情，载入后可回测。");
        } else {
          pendingSelectionRun = false; pendingBatchRun = false; syncRunButtons();
          if (previous) note("行情未切换，仍显示当前股票，可继续回测。");
        }
      },
      run, cancel, editRisk() { $("search-settings").open = true; const input = $("search-stopLoss-min").disabled ? $("search-stopLoss-enabled") : $("search-stopLoss-min"); input.scrollIntoView?.({ block: "nearest" }); input.focus({ preventScroll: true }); }, editParameters() { $("parameters").open = true; parameterEditor.editCurrent(); const input = $("parameter-editor").querySelector("input"); input?.scrollIntoView?.({ block: "nearest" }); input?.focus({ preventScroll: true }); },
      capture() { readFields(); readSearchFields(); return { version: 1, draft: engine.normalizeStrategy(draft), range: contextKey && ranges[contextKey] ? clone(ranges[contextKey]) : null, search: engine.normalizeSearch(searchOptions) }; },
      validate(value) { if (value?.version !== 1) throw new Error("交易方案版本无效。"); engine.normalizeStrategy(value.draft); if (value.search !== undefined) engine.normalizeSearch(value.search); if (value.range && (!/^\d{4}-\d{2}-\d{2}$/.test(value.range.start) || !/^\d{4}-\d{2}-\d{2}$/.test(value.range.end) || value.range.start > value.range.end)) throw new Error("交易方案日期无效。"); },
      restore(value) { this.validate(value); clearComparison(); draft = engine.normalizeStrategy(value.draft); selectedId = ""; if (value.search !== undefined) searchOptions = engine.normalizeSearch(value.search); if (value.range && contextKey) ranges[contextKey] = clone(value.range); renderFields(); renderSearchFields(); updateRange(); changed(); },
      getSnapshot: () => result,
      stepChartStrategy: direction => chartReview.step(direction),
      syncDateWindow() { chartReview.syncWindow(); if (comparisonRows.length) renderComparisonCurve(); },
      syncReferenceMarkers() { if (comparisonRows.length) renderComparisonCurve(); },
      syncMarkerStyle() { chartReview.syncMarkerStyle(); if (comparisonRows.length) renderComparisonCurve(); },
      dispose() { cancel(false); strategySignals?.deactivate(); chartReview.dispose(); endComparisonDrag(); cancelAnimationFrame(comparisonFrame); document.removeEventListener("fullscreenchange", renderComparisonCurve); curveObserver?.disconnect(); }
    };
  }
  window.createTradingSystem = createTradingSystem;
})();
