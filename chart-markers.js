/* Reference-index calculations follow the chart date window and ignore intraday visibility. */
"use strict";
window.createChartMarkers = ({ root, request, year, esc, onChange, getMarkerStyle = () => "line", onMarkerStyle = () => {} }) => {
  const storageKey = "kline30.chart-reference-markers.v1";
  const labels = { up: "上涨", down: "下跌", amplitude: "振幅" };
  const thresholdCategories = ["行业", "概念", "风格"];
  const defaultThresholds = () => ({ up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 7 } });
  const copyThresholds = conditions => Object.fromEntries(Object.keys(labels).map(key => [key, { ...conditions[key] }]));
  let settings = { enabled: true, visibility: { indices: true, industries: true }, thresholds: defaultThresholds(), boardIds: null,
    top: { enabled: false, percent: 10 }, boardThresholds: {}, categoryThresholds: Object.fromEntries(thresholdCategories.map(category => [category, defaultThresholds()])) };
  let boards = [], markers = [], controller = null, generation = 0, timer = null, ready = false;
  let markerResult = null, loadingMarkers = false;
  let invalidTop = false;
  const candidateCache = new Map();
  let stockContext = null, automaticSources = true;
  let dateRange = null;
  let storageAvailable = true;
  function normalizeSettings(value) {
    if (!value || typeof value.enabled !== "boolean" || !Array.isArray(value.boardIds)
      || value.boardIds.length > 1000 || value.boardIds.some(id => typeof id !== "string")) throw new Error("竖线设置无效。");
    const top = value.top ?? { enabled: false, percent: 10 };
    if (!top || typeof top.enabled !== "boolean" || !Number.isFinite(top.percent) || top.percent <= 0 || top.percent > 100) throw new Error("参考标记Top百分比须大于0且不超过100。");
    let thresholds = value.thresholds;
    if (thresholds === undefined) {
      if (!Number.isFinite(value.threshold) || value.threshold < 0) throw new Error("竖线设置无效。");
      thresholds = defaultThresholds();
      thresholds.up.value = thresholds.down.value = value.threshold;
      thresholds.amplitude = { enabled: false, value: 5 };
    }
    const checkedThresholds = conditions => {
      if (!conditions || Array.isArray(conditions) || Object.keys(conditions).some(key => !Object.hasOwn(labels, key)) || Object.keys(labels).some(key =>
        typeof conditions[key]?.enabled !== "boolean" || !Number.isFinite(conditions[key]?.value) || conditions[key].value < 0)) throw new Error("竖线筛选条件无效。");
      return copyThresholds(conditions);
    };
    thresholds = checkedThresholds(thresholds);
    const boardThresholds = value.boardThresholds ?? {}, categoryThresholds = value.categoryThresholds ?? {};
    if (!boardThresholds || typeof boardThresholds !== "object" || Array.isArray(boardThresholds) || Object.keys(boardThresholds).length > 1000
      || Object.keys(boardThresholds).some(id => !/^(sh|sz|bj):\d{6}$/.test(id))) throw new Error("指数独立阈值设置无效。");
    if (!categoryThresholds || typeof categoryThresholds !== "object" || Array.isArray(categoryThresholds)
      || Object.keys(categoryThresholds).some(category => !thresholdCategories.includes(category))) throw new Error("指数分类阈值设置无效。");
    if (value.visibility !== undefined && (!value.visibility || ["indices", "industries"].some(key => typeof value.visibility[key] !== "boolean"))) throw new Error("竖线显示设置无效。");
    const visibility = value.visibility ? { indices: value.visibility.indices, industries: value.visibility.industries }
      : { indices: value.enabled, industries: value.enabled };
    return { enabled: visibility.indices || visibility.industries, visibility, boardIds: [...new Set(value.boardIds)],
      top: { enabled: top.enabled, percent: top.percent },
      thresholds, boardThresholds: Object.fromEntries(Object.entries(boardThresholds).map(([id, conditions]) => [id, checkedThresholds(conditions)])),
      categoryThresholds: Object.fromEntries(thresholdCategories.map(category => [category, checkedThresholds(categoryThresholds[category] ?? thresholds)])) };
  }
  function validate(value) {
    const normalized = normalizeSettings(value);
    if (ready && [...normalized.boardIds, ...Object.keys(normalized.boardThresholds)].some(id => !boards.some(board => board.id === id))) throw new Error("竖线设置包含已不存在的参考指数，请刷新指数列表。");
  }
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    if (value) { settings = normalizeSettings(value); automaticSources = value.sourceMode === "stock"; }
  } catch { /* Missing or old preferences use defaults. */ }
  root.innerHTML = `<div class="section-heading"><h3>参考指数</h3><label class="marker-toggle"><input class="marker-enabled" type="checkbox"> 显示标记</label></div>
    <label class="indicator-picker">统一设置全部样式<select class="marker-style" aria-label="统一事件标记样式">${window.KlineIndicators.markerStyleOptions(true)}</select></label>
    <div class="marker-style-settings">${[["index", "参考指数"], ["industry", "行业"]].map(([kind, label]) => `<label class="indicator-picker">${label}样式<select class="reference-marker-style" data-marker-kind="${kind}" aria-label="${label}事件标记样式">${window.KlineIndicators.markerStyleOptions()}</select></label>`).join("")}</div>
    <p class="section-note">八类标记可分别选择三角、竖线、圆点、菱形、方块、箭头或短柱。行业实心形状按涨跌上下分区；指数为空心形状，竖线贯穿主副图。行业竖线与指数、行业短柱按涨跌幅绝对值对数映射，上涨贴底、下跌贴顶，10%及以上占主图50%；零涨跌或缺失涨跌幅不画短柱。行业竖线及短柱50%半透明，位于K线下层。重叠时两类分别绘制，行业叠加在指数上，提示保留全部来源及各类依据。</p>
    <p class="marker-source-summary section-note" aria-live="polite"></p>
    <div class="marker-top-controls"><label><input class="marker-top-enabled" type="checkbox"> 全部参考来源 Top</label><label>X <input class="marker-top-percent" type="number" min="0" max="100" step="any" required value="10" aria-label="参考标记Top百分比"> %</label></div>
    <p class="section-note">开启Top后，各来源在当前日期窗口内分别保留上涨、下跌、振幅前X%；数量向上取整，边界并列全部保留。条件开关继续生效，关闭后恢复已保存的固定阈值。</p>
    <div class="marker-controls"><details class="marker-quick-indices"><summary>常用指数</summary><div class="marker-main-indices"></div></details>
    <details class="marker-index-picker"><summary>更多指数 <span class="marker-index-count">0</span> 个已选</summary>
      <div class="marker-index-filters"><label>指数分类 <select class="marker-index-category" aria-label="竖线指数分类"><option value="all">全部指数</option><option value="沪市指数">沪市指数</option><option value="深市指数">深市指数</option><option value="北证指数">北交所指数</option><option value="行业">行业指数</option><option value="概念">概念指数</option><option value="风格">风格指数</option><option value="地域">地域指数</option></select></label>
      <input class="marker-index-search" type="search" placeholder="指数名称 / 代码 / 拼音 / 首字母" aria-label="搜索竖线参考指数"></div>
      <div class="marker-index-actions"><button class="text-button marker-index-all" type="button">选中筛选结果</button><button class="text-button marker-index-clear" type="button">取消筛选结果</button><button class="text-button marker-index-clear-all" type="button">清空全部</button></div><div class="marker-index-list"></div></details>
    <button class="btn marker-refresh" type="button">刷新指数及标记</button></div>
    <div class="marker-category-groups"></div><details class="marker-selected-thresholds" hidden><summary>更多已选指数的独立阈值</summary><div></div></details>
    <details class="marker-unified-thresholds"><summary>统一设置所有阈值</summary><p class="section-note">这里的修改会同步到所有指数和分类；各项仍可分别调整。</p>
      <div class="marker-conditions">${Object.entries(labels).map(([key, label]) => `<div><label><input class="marker-trigger-${key}" type="checkbox" aria-label="统一启用${label}筛选"> ${label}超过</label><input class="marker-threshold-${key}" type="number" min="0" step="any" required aria-label="统一${label}阈值百分比"><span>%</span></div>`).join("")}</div></details>
    <button class="btn marker-reset-thresholds" type="button">恢复默认阈值（5% / 5% / 7%）</button>
    <p class="marker-status section-note" role="status"></p><details class="marker-issues" hidden><summary>查看日线缺失及异常</summary><ul></ul></details>
    <details class="marker-method section-note"><summary>事件规则与颜色说明</summary><p>涨跌幅 =（当日收盘 − 昨收）/ 昨收 × 100%；振幅 =（当日最高 − 最低）/ 昨收 × 100%。任一所选指数命中任一启用条件即标记，严格超过阈值才触发。颜色区分触发条件：涨跌幅达标时红涨绿跌；仅振幅达标时，按来源指数当日涨跌使用橙涨蓝跌，平盘紫色，颜色按振幅越大越深。价格主图顶部显示代表指数缩写（上、深、创、科、北），完整名称保留在悬停提示中；相邻日期的缩写重叠时分行显示，其他标记样式也显示来源缩写。常用指数竖线根部用“上、深、创、科、北”分别表示上证、深证、创业板、科创板、北交所，标记沿用竖线颜色。其他指数显示指数名称，长名称省略显示，完整名称可悬停K线查看；缺少名称时显示沪／深／北及六位代码。同日或同一周/月周期，指数和行业各保留一个代表标记，根部显示代表指数；每类优先涨跌幅达标来源，再取对应绝对幅度最大者，相同时按指数ID排序。行业在指数上叠加，悬浮K线分别查看两类依据与全部来源。触发日仍按日期计数，区间结束日包含触发日。</p></details>`;
  const el = name => root.querySelector(".marker-" + name);
  const normalize = SearchUtils.normalizeSearch;
  const chosen = () => new Set(settings.boardIds || []);
  const boardCategory = board => board.category?.startsWith("行业") ? "行业" : board.category;
  const thresholdsFor = board => board ? settings.boardThresholds[board.id] || settings.categoryThresholds[boardCategory(board)] || settings.thresholds : settings.thresholds;
  const numericThresholds = conditions => Object.fromEntries(Object.entries(conditions).map(([key, condition]) => [key, condition.enabled ? settings.top.enabled ? 0 : condition.value : null]));
  function thresholdFields(conditions, label, attribute, identity) {
    return `<div class="marker-independent-conditions" ${attribute}="${esc(identity)}">${Object.entries(labels).map(([key, name]) =>
      `<div class="marker-threshold-cell"><label><input type="checkbox" data-marker-trigger="${key}" aria-label="启用${esc(label)}${name}筛选" ${conditions[key].enabled ? "checked" : ""}>${name}</label>
       <input type="number" min="0" step="any" required data-marker-value="${key}" aria-label="${esc(label)}${name}阈值百分比" value="${conditions[key].value}" ${conditions[key].enabled ? "" : "disabled"}><span>%</span></div>`).join("")}</div>`;
  }
  function matchingBoards() {
    const query = normalize(el("index-search").value), category = el("index-category").value;
    const exchange = { "沪市指数": "sh", "深市指数": "sz", "北证指数": "bj" }[category];
    return boards.filter(board => (category === "all" || (exchange
      ? board.exchange === exchange && ["主要指数", "沪市指数", "深市指数", "北证指数"].includes(board.category)
      : board.category === category || (category === "行业" && board.category?.startsWith("行业"))))
      && SearchUtils.matchesSearch(board, query));
  }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify({ ...settings, sourceMode: automaticSources ? "stock" : "manual" })); storageAvailable = true; }
    catch { storageAvailable = false; }
  }
  function publish(next) {
    if (invalidTop) next = [];
    else if (settings.top.enabled) next = window.KlineIndicators.rankReferenceMarkers(next, settings.top.percent);
    const catalog = new Map(boards.map(board => [board.id, board]));
    markers = next.map(marker => ({ ...marker, sources: marker.sources.map(source => ({ ...source,
      indexName: catalog.get(source.boardId)?.name || source.name,
      sourceType: catalog.get(source.boardId)?.category?.startsWith("行业") ? "industry" : "index" }))
      .filter(source => settings.visibility[source.sourceType === "industry" ? "industries" : "indices"]) })).filter(marker => marker.sources.length);
    onChange(markers);
  }
  function renderConditions() {
    el("top-enabled").checked = settings.top.enabled;
    if (!invalidTop && document.activeElement !== el("top-percent")) el("top-percent").value = settings.top.percent;
    el("top-percent").disabled = !settings.top.enabled;
    el("enabled").checked = settings.enabled;
    el("enabled").indeterminate = settings.enabled && !(settings.visibility.indices && settings.visibility.industries);
    for (const [key, condition] of Object.entries(settings.thresholds)) {
      el("trigger-" + key).checked = condition.enabled;
      const input = el("threshold-" + key);
      if (document.activeElement !== input) input.value = condition.value;
      input.disabled = settings.top.enabled || !condition.enabled;
    }
    for (const group of root.querySelectorAll(".marker-independent-conditions")) {
      const conditions = group.dataset.markerThresholdCategory ? settings.categoryThresholds[group.dataset.markerThresholdCategory]
        : thresholdsFor(boards.find(board => board.id === group.dataset.markerThresholdBoard));
      for (const [key, condition] of Object.entries(conditions)) {
        group.querySelector(`[data-marker-trigger="${key}"]`).checked = condition.enabled;
        const input = group.querySelector(`[data-marker-value="${key}"]`);
        if (document.activeElement !== input) input.value = condition.value;
        input.disabled = settings.top.enabled || !condition.enabled;
      }
    }
  }
  function renderChoices() {
    renderConditions();
    const selected = chosen();
    const sourceNames = boards.filter(board => selected.has(board.id)).map(board => board.name);
    const hasIndustry = boards.some(board => selected.has(board.id) && board.category?.startsWith("行业"));
    el("source-summary").textContent = (stockContext ? stockContext.stock.name + " · " : "")
      + (automaticSources ? "默认来源：" : "当前来源：") + (sourceNames.join("、") || "未选择")
      + (stockContext && automaticSources && !hasIndustry ? " · 未匹配到行业指数" : "");
    const main = window.KlineIndicators.commonReferenceIndices.map(index => [index.label,
      index.ids.map(id => boards.find(board => board.id === id)).find(Boolean)]);
    const indexSymbol = board => {
      const index = window.KlineIndicators.commonIndexMarker(board.id);
      return index ? `<b class="marker-index-symbol" data-marker-index-symbol="${esc(board.id)}" title="${esc(index.label)}竖线根部标记" aria-hidden="true">${index.mark}</b>` : "";
    };
    el("main-indices").innerHTML = main.map(([label, board]) => board
      ? `<div class="marker-index-entry"><label title="${esc(board.name)} ${esc(board.code)}"><input type="checkbox" data-marker-board="${esc(board.id)}" ${selected.has(board.id) ? "checked" : ""}>${indexSymbol(board)}${label === board.name ? esc(board.name) : label + " · " + esc(board.name)}${board.hasDailyData ? "" : "（缺日线）"}</label>${thresholdFields(thresholdsFor(board), board.name, "data-marker-threshold-board", board.id)}</div>`
      : `<span class="section-note">${label}：目录未找到</span>`).join("");
    const categoryDetails = [...el("category-groups").querySelectorAll("details")];
    const openCategories = categoryDetails.length ? new Set(categoryDetails.filter(detail => detail.open).map(detail => detail.dataset.markerCategory)) : new Set(thresholdCategories);
    el("category-groups").innerHTML = thresholdCategories.map(category => `<details class="marker-category-thresholds" data-marker-category="${category}" ${openCategories.has(category) ? "open" : ""}><summary>${category}指数阈值</summary>
      ${thresholdFields(settings.categoryThresholds[category], category + "指数", "data-marker-threshold-category", category)}</details>`).join("");
    const mainIds = new Set(main.map(([, board]) => board?.id));
    const extra = boards.filter(board => selected.has(board.id) && !mainIds.has(board.id) && !thresholdCategories.includes(boardCategory(board)));
    el("selected-thresholds").hidden = !extra.length;
    el("selected-thresholds").querySelector("div").innerHTML = extra.map(board => `<div class="marker-index-entry"><p>${esc(board.name)}</p>
      ${thresholdFields(thresholdsFor(board), board.name, "data-marker-threshold-board", board.id)}</div>`).join("");
    el("index-count").textContent = selected.size;
    el("index-list").innerHTML = matchingBoards().map(board => `<label><input type="checkbox" data-marker-board="${esc(board.id)}" ${selected.has(board.id) ? "checked" : ""}>${indexSymbol(board)}<span>${esc(board.name)} <small>${esc(board.code)} · ${esc(board.category)}${board.hasDailyData ? "" : " · 缺日线"}</small></span></label>`).join("") || '<p class="section-note">没有匹配的参考指数。</p>';
    renderConditions();
  }
  function invalidate() {
    generation++; controller?.abort(); clearTimeout(timer); timer = null;
    markerResult = null; loadingMarkers = false;
    publish([]); el("issues").hidden = true;
  }
  function readThresholds() {
    if (settings.top.enabled && invalidTop) throw new Error("参考标记Top百分比须大于0且不超过100。");
    for (const [key, condition] of Object.entries(settings.thresholds)) {
      const input = el("threshold-" + key);
      if (!settings.top.enabled && condition.enabled && (!input.checkValidity() || !Number.isFinite(input.valueAsNumber))) throw new Error(`请填写非负有限的${labels[key]}阈值。`);
    }
    for (const input of root.querySelectorAll("[data-marker-value]")) if (!input.disabled && (!input.checkValidity() || !Number.isFinite(input.valueAsNumber))) {
      throw new Error(`请填写非负有限的${labels[input.dataset.markerValue]}阈值。`);
    }
    const selected = boards.filter(board => chosen().has(board.id));
    if ((selected.length ? selected.map(thresholdsFor) : [settings.thresholds]).every(conditions => Object.values(conditions).every(condition => !condition.enabled))) {
      throw new Error("至少启用一个所选指数的竖线筛选条件。");
    }
    return { thresholds: numericThresholds(settings.thresholds),
      boardThresholds: Object.fromEntries(selected.filter(board => settings.boardThresholds[board.id]).map(board => [board.id, numericThresholds(settings.boardThresholds[board.id])])),
      categoryThresholds: Object.fromEntries(Object.entries(settings.categoryThresholds).map(([category, conditions]) => [category, numericThresholds(conditions)])) };
  }
  function renderMarkerStatus() {
    if (invalidTop) { el("status").textContent = "参考标记Top百分比须大于0且不超过100。"; return; }
    if (!settings.enabled) { el("status").textContent = "竖线已关闭。"; return; }
    if (!markerResult) return;
    const ends = (markerResult.boards || []).filter(board => board.dataEnd).map(board => board.dataEnd).sort();
    const selected = boards.filter(board => chosen().has(board.id));
    const unique = new Set(selected.map(board => JSON.stringify(numericThresholds(thresholdsFor(board)))));
    const conditions = settings.top.enabled ? `各来源独立 Top ${settings.top.percent}% · 边界并列全部保留` : unique.size > 1 ? "按指数 / 分类独立阈值" : Object.entries(selected.length ? thresholdsFor(selected[0]) : settings.thresholds)
      .filter(([, condition]) => condition.enabled).map(([key, condition]) => `${labels[key]} > ${condition.value}%`).join(" / ");
    el("status").textContent = `${dateRange.start} — ${dateRange.end} · 共 ${markers.length} 个触发日 · ${conditions}${ends.length ? " · 日线截至 " + ends[0] + (ends.at(-1) !== ends[0] ? "—" + ends.at(-1) : "") : ""}${markerResult.issues?.length ? " · " + markerResult.issues.length + " 项日线缺失或异常" : ""}${storageAvailable ? " · 设置已保存" : " · 设置仅在本次打开页面内保留"}`;
  }
  async function load() {
    invalidate();
    if (!settings.enabled) { el("status").textContent = "竖线已关闭。"; return; }
    let thresholds;
    try { thresholds = readThresholds(); } catch (error) { el("status").textContent = error.message; return; }
    if (!ready) return;
    if (!settings.boardIds.length) { el("status").textContent = "请选择至少一个参考指数。"; return; }
    if (!dateRange) { el("status").textContent = "等待图表时间范围…"; return; }
    const version = generation;
    controller = new AbortController();
    loadingMarkers = true;
    el("status").textContent = "正在读取参考指数日线…";
    try {
      const body = { year: Number(year), ...dateRange, boardIds: settings.boardIds, ...thresholds }, key = JSON.stringify(body);
      const result = candidateCache.get(key) || await request("/api/board-indices/markers", { method: "POST", body, signal: controller.signal });
      if (version !== generation) return;
      if (!Array.isArray(result.markers) || result.markers.some(marker => !/^\d{4}-\d{2}-\d{2}$/.test(marker.date) || !Array.isArray(marker.sources))) throw new Error("竖线日期数据无效。");
      candidateCache.set(key, result);
      while (candidateCache.size > 12) candidateCache.delete(candidateCache.keys().next().value);
      markerResult = result; publish(result.markers); renderMarkerStatus();
      el("issues").hidden = !result.issues?.length;
      el("issues").querySelector("ul").innerHTML = (result.issues || []).map(issue => `<li>${esc(issue.boardName)}${issue.date ? " · " + esc(issue.date) : ""}：${esc(issue.reason)}</li>`).join("");
    } catch (error) { if (version === generation && !error.cancelled) el("status").textContent = settings.enabled ? error.message + "，可点击刷新重试。" : "竖线已关闭。"; }
    finally { if (version === generation) loadingMarkers = false; }
  }
  async function loadCatalog() {
    candidateCache.clear();
    invalidate(); ready = false;
    el("status").textContent = "正在读取竖线参考指数…";
    el("refresh").disabled = true;
    try {
      const result = await request("/api/board-indices");
      if (!Array.isArray(result.indices)) throw new Error("参考指数目录无效。");
      boards = result.indices.filter(board => !board.synthetic);
      const valid = new Set(boards.map(board => board.id));
      if (stockContext && automaticSources) settings.boardIds = stockBoardIds();
      else if (settings.boardIds === null) settings.boardIds = [];
      else settings.boardIds = settings.boardIds.filter(id => valid.has(id));
      settings.boardThresholds = Object.fromEntries(Object.entries(settings.boardThresholds).filter(([id]) => valid.has(id)));
      ready = true; save(); renderChoices(); await load();
    } catch (error) { el("status").textContent = error.message + "，可点击刷新指数及竖线重试。"; }
    finally { el("refresh").disabled = false; }
  }
  function changeSelection(selected) {
    if (selected.size > 1000) { renderChoices(); el("status").textContent = "最多选择1000个指数，请缩小分类或搜索范围。"; return; }
    automaticSources = false;
    settings.boardIds = [...selected]; save(); renderChoices(); load();
  }
  function stockBoardIds() {
    const marketId = { sh: "sh:000001", sz: "sz:399001", bj: "bj:899050" }[stockContext.stock.exchange];
    const industries = [...stockContext.industries].sort((a, b) => b.id.length - a.id.length || a.id.localeCompare(b.id));
    const candidates = boards.filter(board => board.category?.startsWith("行业"))
      .sort((a, b) => (a.category === "行业" ? 0 : 1) - (b.category === "行业" ? 0 : 1) || a.id.localeCompare(b.id));
    const industry = industries.map(group => candidates.find(board => normalize(board.name) === normalize(group.name))).find(Boolean);
    return [industry?.id, boards.find(board => board.id === marketId)?.id].filter(Boolean);
  }
  function setStockContext(stock, industries, preserveSelection = false) {
    const previousMode = automaticSources;
    if (preserveSelection) automaticSources = false;
    else if (stockContext && stockContext.stock.key !== stock.key) automaticSources = true;
    stockContext = { stock, industries };
    if (!ready) { if (previousMode !== automaticSources) save(); if (automaticSources) invalidate(); return; }
    if (automaticSources) {
      const ids = stockBoardIds();
      if (ids.join(",") !== (settings.boardIds || []).join(",")) {
        settings.boardIds = ids; save(); renderChoices(); load(); return;
      }
    }
    if (previousMode !== automaticSources) save();
    renderChoices();
  }
  function setDateRange(range) {
    const next = range?.start && range?.end ? { start: String(range.labelStart || range.start).slice(0, 10), end: String(range.end).slice(0, 10) } : null;
    if (next?.start === dateRange?.start && next?.end === dateRange?.end) return;
    candidateCache.clear();
    dateRange = next;
    invalidate();
    el("status").textContent = !settings.enabled ? "竖线已关闭。" : next ? "正在更新窗口内标记…" : "等待图表时间范围…";
    if (settings.enabled && next) timer = setTimeout(load, 250);
  }
  root.addEventListener("change", event => {
    const id = event.target.dataset.markerBoard;
    if (!id) return;
    const selected = chosen(); if (event.target.checked) selected.add(id); else selected.delete(id);
    changeSelection(selected);
  });
  function setEnabled(enabled) {
    return setVisibility({ indices: enabled, industries: enabled });
  }
  function setVisibility(visibility) {
    settings.visibility = { ...settings.visibility, ...visibility };
    settings.enabled = settings.visibility.indices || settings.visibility.industries;
    save(); renderConditions(); publish(markerResult?.markers || []); renderMarkerStatus();
    if (settings.enabled && !markerResult && !loadingMarkers) return load();
  }
  const syncMarkerStyle = () => {
    el("style").value = getMarkerStyle();
    root.querySelectorAll(".reference-marker-style").forEach(select => { select.value = getMarkerStyle(select.dataset.markerKind); });
  };
  syncMarkerStyle();
  el("style").addEventListener("change", () => onMarkerStyle(el("style").value));
  root.querySelectorAll(".reference-marker-style").forEach(select => select.addEventListener("change", () => onMarkerStyle(select.value, select.dataset.markerKind)));
  el("enabled").addEventListener("change", () => setEnabled(el("enabled").checked));
  el("top-enabled").addEventListener("change", () => {
    settings.top.enabled = el("top-enabled").checked;
    invalidTop = false; el("top-percent").value = settings.top.percent;
    save(); renderConditions(); load();
  });
  el("top-percent").addEventListener("input", () => {
    const input = el("top-percent"), value = input.valueAsNumber;
    invalidTop = !Number.isFinite(value) || value <= 0 || value > 100;
    if (!invalidTop) { settings.top.percent = value; save(); }
    publish(markerResult?.markers || []); renderMarkerStatus();
    if (!invalidTop && settings.top.enabled && !markerResult && !loadingMarkers) load();
  });
  function updateUniformCondition(key, field, value) {
    for (const conditions of [settings.thresholds, ...Object.values(settings.boardThresholds), ...Object.values(settings.categoryThresholds)]) conditions[key][field] = value;
  }
  for (const key of Object.keys(labels)) {
    el("trigger-" + key).addEventListener("change", () => {
      updateUniformCondition(key, "enabled", el("trigger-" + key).checked);
      save(); renderConditions(); load();
    });
    el("threshold-" + key).addEventListener("input", () => {
      invalidate();
      const input = el("threshold-" + key), value = input.valueAsNumber;
      if (!input.checkValidity() || !Number.isFinite(value) || value < 0) { el("status").textContent = `请填写非负有限的${labels[key]}阈值。`; return; }
      updateUniformCondition(key, "value", value); save(); renderConditions();
      el("status").textContent = "正在更新竖线…";
      timer = setTimeout(load, 250);
    });
  }
  function editIndependent(event, field) {
    const key = field === "enabled" ? event.target.dataset.markerTrigger : event.target.dataset.markerValue;
    if (!key) return;
    invalidate();
    const value = field === "enabled" ? event.target.checked : event.target.valueAsNumber;
    if (field === "value" && (!event.target.checkValidity() || !Number.isFinite(value) || value < 0)) {
      el("status").textContent = `请填写非负有限的${labels[key]}阈值。`; return;
    }
    const group = event.target.closest(".marker-independent-conditions"), category = group.dataset.markerThresholdCategory, id = group.dataset.markerThresholdBoard;
    const conditions = category ? settings.categoryThresholds[category]
      : settings.boardThresholds[id] ||= copyThresholds(thresholdsFor(boards.find(board => board.id === id)));
    conditions[key][field] = value; save(); renderConditions();
    el("status").textContent = "正在更新竖线…";
    timer = setTimeout(load, field === "enabled" ? 0 : 250);
  }
  root.addEventListener("change", event => editIndependent(event, "enabled"));
  root.addEventListener("input", event => editIndependent(event, "value"));
  el("reset-thresholds").addEventListener("click", () => {
    settings.thresholds = defaultThresholds(); settings.boardThresholds = {};
    settings.categoryThresholds = Object.fromEntries(thresholdCategories.map(category => [category, defaultThresholds()]));
    save(); renderChoices(); load();
  });
  el("index-search").addEventListener("input", renderChoices);
  el("index-category").addEventListener("change", renderChoices);
  el("index-all").addEventListener("click", () => changeSelection(new Set([...chosen(), ...matchingBoards().map(board => board.id)])));
  el("index-clear").addEventListener("click", () => {
    const matching = new Set(matchingBoards().map(board => board.id));
    changeSelection(new Set([...chosen()].filter(id => !matching.has(id))));
  });
  el("index-clear-all").addEventListener("click", () => changeSelection(new Set()));
  el("refresh").addEventListener("click", loadCatalog);
  renderChoices(); loadCatalog();
  return { getSettings: () => normalizeSettings({ ...settings, boardIds: settings.boardIds || [] }), validateSettings: validate, setStockContext, setDateRange, setVisibility,
    syncMarkerStyle,
    async restoreSettings(value) {
      validate(value); settings = normalizeSettings(value); invalidTop = false; automaticSources = false; save();
      for (const [key, condition] of Object.entries(settings.thresholds)) el("threshold-" + key).value = condition.value;
      renderChoices(); await load();
    } };
};
