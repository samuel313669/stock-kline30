/* Market statistics are queried independently from the eight chart visibility switches. */
"use strict";
window.createMarketStatistics = ({ root, request, getScope, openStock, onAddBasket, isInBasket, escapeHTML: esc, year, today }) => {
  const times = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"];
  const slotStarts = ["09:30", "10:00", "10:30", "11:00", "13:00", "13:30", "14:00", "14:30"];
  const state = { days: 0, start: null, end: null, scope: "all", slot: "10:00", sort: "upRate", order: "desc", search: "", minSamples: 0, page: 1 };
  const fields = [["count", "样本数"], ["up", "上涨"], ["down", "下跌"], ["flat", "平盘"], ["upRate", "上涨占比"], ["avgReturn", "平均涨跌"], ["avgAmplitude", "平均振幅"], ["totalVolume", "总成交量"], ["avgVolume", "平均成交量"]];
  let started = false, building = false, ready = false, generation = 0, timer = null, poll = null;
  let result = null, resultSegmented = false, scopeSignature = "", issuesPage = 1;
  let boardList = [], boardsLoaded = false, boardsLoading = false, selectedBoardId = "";
  let segmentData = null, selectedSegment = null, segmentDirty = true, segmentVersion = 0, segmentLoading = false;
  let pendingBoardExecution = false;
  let parameterSearch = null, marketVersion = null;
  let scopeTimer = null, focusRanking = false;
  let queryController = null, segmentController = null, summaryController = null, exportController = null;
  let appliedRankingQuery = null, pendingRestoreRange = null;
  const favoriteBoards = new Set();
  try { const saved = JSON.parse(localStorage.getItem("kline30.favorite-indices.v1")); if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string" && /^(sh|sz|bj):[0-9]{6}$/.test(id)) favoriteBoards.add(id); } catch { }
  const segmentParametersKey = "kline30.segment-parameters.v1";
  const preferencesKey = "kline30.market-preferences.v1";
  let preferencesReady = false, preferenceSaveQueued = false;
  const thresholdDefaults = { up: 3, down: 3, amplitude: 5 };
  const segmentParameters = new Map();
  let segmentStorageAvailable = true;
  const periodView = window.periodStatsView;
  let rankingMode = "slot", periodRanking = null, periodSummaryGeneration = 0;
  let displayMode = "matrix", matrixMetric = "avgReturn", selectedMatrixKey = null, selectedMatrixSlot = null;
  const periodSort = { sort: "periodReturn", order: "desc" };
  const overallFields = [["stocks", "参与股票（去重）"], ...fields.map(([key, label]) => [key, ["up", "down", "flat"].includes(key) ? label + "K线" : label])];
  const number = value => value.toLocaleString("zh-CN");
  const volume = value => value >= 1e8 ? (value / 1e8).toFixed(2) + "亿" : value >= 1e4 ? (value / 1e4).toFixed(2) + "万" : number(Math.round(value));
  const format = (key, value) => value === null ? "—" : key.endsWith("Volume") ? volume(value) : ["upRate", "avgReturn", "avgAmplitude"].includes(key) ? (key === "avgReturn" && value > 0 ? "+" : "") + value.toFixed(2) + "%" : number(value);
  const tone = (key, value) => key === "avgReturn" ? (value > 0 ? "up" : value < 0 ? "down" : "") : "";
  const heatTone = (value, maxAbs = 0) => {
    if (!Number.isFinite(value) || Math.abs(value) < 0.005) return "heat-flat";
    const ratio = maxAbs > 0 ? Math.abs(value) / maxAbs : 1;
    const level = ratio >= .7 ? 3 : ratio >= .35 ? 2 : 1;
    return `${value > 0 ? "heat-up" : "heat-down"}-${level}`;
  };
  const cells = (row, maxReturn = 0) => fields.map(([key]) => `<td class="${tone(key, row[key])}${key === "avgReturn" ? " " + heatTone(row[key], maxReturn) : ""}" title="${esc(row[key] ?? "无样本")}">${format(key, row[key])}</td>`).join("");

  root.innerHTML = `
    <section class="panel stats-filter-panel" aria-label="统计范围">
      <div class="section-heading"><div><h2>全市场时段统计</h2><p class="section-note">${year}年 · 每根有效30分钟K线等权 · 8个时段全部参与</p></div><button id="stats-refresh" class="btn" type="button" aria-keyshortcuts="Alt+R">刷新统计 <kbd>Alt+R</kbd></button></div>
      <div class="stats-filters">
        <label>股票范围<select id="stats-scope"><option value="all">全市场</option><option value="list">当前列表范围</option></select></label>
        <label>日期范围<select id="stats-days"><option value="20">最近20个交易日</option><option value="60">最近60个交易日</option><option value="120">最近120个交易日</option><option value="0" selected>今年全部</option><option value="custom">自定义日期</option></select></label>
        <label>开始日期<input id="stats-start" type="date" min="${year}-01-01" max="${today}" disabled></label>
        <label>结束日期<input id="stats-end" type="date" min="${year}-01-01" max="${today}" disabled></label>
        <button id="stats-apply" type="button" class="btn" disabled>应用日期</button>
      </div>
      <p id="stats-scope-note" class="section-note stats-padding"></p>
      <p class="section-note stats-padding">涨跌以本根收盘相对开盘计算，平盘计入分母；停牌及不完整K线不补零。成交量单位：股。</p>
      <div class="segment-mode"><label><input id="stats-segment-mode" type="checkbox"> 按参考指数日线分段</label><span class="section-note">参考指数只划分日期，统计股票仍沿用上方范围。</span></div>
      <div id="stats-segment-controls" hidden>
        <div class="stats-filters segment-filters"><label class="segment-board-search">搜索参考指数<input id="stats-board-search" type="search" placeholder="名称 / 代码 / 拼音或首字母" title="支持拼音全拼和首字母，如 chuangyebanzhi / cybz" autocomplete="off"></label><button id="stats-board-reload" type="button" class="btn">刷新指数列表</button><span id="stats-board-count" class="section-note"></span></div>
        <p id="stats-board-selection" class="section-note stats-padding" role="status">点击参考指数即可生成分段。</p>
        <div id="stats-board" class="segment-board-list" role="region" aria-label="参考指数平铺列表，可滚动" tabindex="0"><p class="section-note">正在加载参考指数…</p></div>
        <div class="segment-thresholds">${[["up", "上涨", 3], ["down", "下跌", 3], ["amplitude", "振幅", 5]].map(([key, label, value]) => `<div><label><input id="stats-trigger-${key}" type="checkbox" checked> ${label}超过</label><input id="stats-threshold-${key}" type="number" aria-label="${label}阈值百分比" min="0" step="any" value="${value}" required><span>%</span></div>`).join("")}<button id="stats-generate" type="button" class="btn" aria-keyshortcuts="Alt+Y" title="生成分段（Alt+Y）">生成分段 <kbd aria-hidden="true">Alt+Y</kbd></button></div>
        <p id="stats-parameter-note" class="section-note stats-padding"></p>
        <div class="stats-padding"><button id="stats-find-parameters" type="button" class="btn">寻找最佳参数</button></div>
        <details id="stats-parameter-search" class="parameter-search"></details>
        <p class="section-note stats-padding">按日线昨收计算涨跌幅与振幅，任一启用条件严格超过阈值即切段。触发日归入前段，下一交易日开始新段；日线收盘后确定。</p>
        <p id="stats-board-status" class="section-note stats-padding" role="status"></p><p id="stats-segment-status" class="stats-padding" role="status"></p>
        <div id="stats-segment-output" hidden><p id="stats-segment-range" class="section-note stats-padding"></p><p id="stats-segment-applied" class="section-note stats-padding"></p>
          <div class="table-scroll segment-scroll" tabindex="0" aria-label="日期分段列表，可滚动"><table class="segment-table"><thead><tr><th>区间</th><th>起止日期</th><th>交易日</th><th>触发日</th><th>触发日涨跌</th><th>触发日振幅</th><th>指数区间涨跌</th><th>指数区间振幅</th><th>股票平均区间涨跌</th><th>结束原因</th></tr></thead><tbody id="stats-segment-rows"></tbody></table></div>
          <details id="stats-segment-issues" class="segment-issues" hidden><summary>分割可能不完整 · 查看无法判断的日期</summary><ul id="stats-segment-issue-list"></ul></details>
        </div>
      </div>
    </section>
    <div id="stats-progress" class="stats-progress" hidden><progress id="stats-progress-bar" max="1" value="0" aria-label="全市场计算进度"></progress><p id="stats-progress-text"></p></div>
    <p id="stats-status" class="stats-status" role="status" aria-live="polite"></p>
    <section id="stats-period-progress" class="panel" hidden></section>
    <section id="stats-comparison" class="panel" aria-label="两个时间段对比"></section>
    <section id="stats-all-segments" aria-label="全部分段时段统计" hidden><div class="all-segments-heading"><h3 id="stats-all-segments-title"></h3><p class="section-note">各段按时间先后展示；点击时段或“查看本段排名”查看对应个股排名。[ / ] 切换上一段 / 下一段；1–8 切换排名时段。</p></div><div id="stats-all-segment-tables"></div></section>
    <div id="stats-results" hidden>
      <h3 id="stats-selected-range" class="selected-range-heading" hidden></h3>
      <div id="stats-macro-kpis" class="stats-macro-kpis" aria-label="市场雷达核心指标"></div>
      <div id="stats-coverage" class="stats-coverage"></div>
      <section id="stats-summary-panel" class="panel"><div class="section-heading"><h3>8个时段 · 市场汇总</h3><p class="section-note">点击时段或按 1–8 查看对应排名</p></div>
        <div id="stats-rhythm" class="stats-rhythm" role="group" aria-label="八时段市场节奏"></div>
        <details class="stats-summary-table-details"><summary>展开 8 时段明细汇总表</summary>
        <div class="table-scroll" tabindex="0" aria-label="时段汇总表，可横向滚动"><table class="market-table"><thead><tr><th scope="col">时段</th><th scope="col">参与股票</th>${fields.map(([, label]) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody id="stats-summary"></tbody></table></div>
        </details>
      </section>
      <section id="stats-ranking-panel" class="panel"><div class="section-heading"><div><h3 id="stats-ranking-title">10:00 · 个股排名</h3><p id="stats-ranking-note" class="section-note">点击股票打开图表；点击列名排序，同值按样本数、代码排序</p></div><span id="stats-ranking-count" class="badge"></span></div>
        <div class="stats-rank-filters"><div id="stats-display-toggle" class="stats-display-toggle" role="group" aria-label="排名展示方式"><button type="button" class="btn" data-stats-display="matrix" aria-pressed="true">热力矩阵</button><button type="button" class="btn" data-stats-display="table" aria-pressed="false">详细排名</button></div><label>排名口径<select id="stats-ranking-mode"><option value="slot">30分钟时段</option><option value="period">整段表现</option></select></label><label>时段<select id="stats-slot">${times.map(t => `<option>${t}</option>`).join("")}</select></label><label class="stats-rank-search">排名内搜索<input id="stats-search" type="search" placeholder="名称 / 代码 / 拼音 / 首字母" autocomplete="off" aria-keyshortcuts="/"></label><label>最少样本数<input id="stats-minimum" type="number" value="0" min="0" max="100000" step="1"></label><span class="section-note">仅筛选排名，不改变上方汇总</span></div>
        <div id="stats-matrix-layout" class="stats-matrix-layout">
          <section class="stats-matrix-card" aria-label="个股与时段表现矩阵">
            <div class="stats-matrix-toolbar">
              <div class="stats-matrix-metrics" role="group" aria-label="热力指标">
                <button type="button" class="btn" data-matrix-metric="avgReturn" aria-pressed="true">平均涨跌</button>
                <button type="button" class="btn" data-matrix-metric="upRate" aria-pressed="false">上涨占比</button>
                <button type="button" class="btn" data-matrix-metric="avgAmplitude" aria-pressed="false">平均振幅</button>
              </div>
              <div class="stats-matrix-sort">
                <label>排序<select id="stats-matrix-sort" aria-label="矩阵排序指标"><option value="upRate">上涨占比</option><option value="avgReturn">平均涨跌</option><option value="avgAmplitude">平均振幅</option><option value="count">样本数</option><option value="up">上涨</option><option value="down">下跌</option><option value="flat">平盘</option><option value="totalVolume">总成交量</option><option value="avgVolume">平均成交量</option><option value="key">股票代码</option><option value="name">名称</option></select></label>
                <button id="stats-matrix-order" type="button" class="btn" aria-label="切换排序方向">降序 ↓</button>
              </div>
            </div>
            <div class="table-scroll stats-matrix-scroll" tabindex="0" aria-label="个股×8时段表现矩阵，可横向滚动">
              <table class="heat-matrix-table"><thead id="stats-matrix-head"></thead><tbody id="stats-matrix-body"></tbody></table>
            </div>
            <div class="stats-matrix-legend">
              <span class="stats-legend-scale" id="stats-matrix-scale"></span>
              <span class="section-note">点击单元格下钻明细 · 方向键导航 · Enter 打开个股K线</span>
            </div>
          </section>
          <aside id="stats-matrix-detail" class="stats-matrix-detail" aria-label="时段下钻明细"></aside>
        </div>
        <div id="stats-ranking-table-wrap" class="table-scroll" tabindex="0" aria-label="个股排名表，可横向滚动" hidden><table class="market-table"><thead id="stats-ranking-head"></thead><tbody id="stats-ranking"></tbody></table></div>
        <div class="stats-pagination"><button id="stats-prev" type="button" class="btn">上一页</button><span id="stats-page"></span><button id="stats-next" type="button" class="btn">下一页</button></div>
      </section>
      <details id="stats-issues" class="panel stats-issues"><summary id="stats-issues-title">数据覆盖明细</summary><p id="stats-issues-note" class="section-note"></p><div class="table-scroll" tabindex="0" aria-label="数据覆盖明细，可横向滚动"><table><thead id="stats-issues-head"></thead><tbody id="stats-issues-rows"></tbody></table></div><div class="stats-pagination"><button id="stats-issues-prev" type="button" class="btn">上一页明细</button><span id="stats-issues-page"></span><button id="stats-issues-next" type="button" class="btn">下一页明细</button></div></details>
      <p class="section-note">来源：通达信本地行情。30分钟统计由5分钟K线聚合，只计日内表现；整段与触发后股票表现使用日线及 Tushare 因子复权，包含隔夜收益。成交量单位为股，均不扣交易费用。</p>
    </div>`;
  const el = id => root.querySelector("#stats-" + id);
  const exportButton = document.createElement("button");
  exportButton.type = "button"; exportButton.className = "btn export-button";
  exportButton.textContent = "导出全部匹配排名"; exportButton.disabled = true;
  el("ranking-panel").querySelector(".section-heading").appendChild(exportButton);
  exportButton.addEventListener("click", async () => {
    if (!appliedRankingQuery || root.classList.contains("stats-pending") || (rankingMode === "period" && !periodRanking)) return;
    exportController?.abort(); exportController = new AbortController();
    const version = generation; exportButton.disabled = true;
    try { await window.KlineExports.download(request, rankingMode === "period" ? "period-ranking" : "market-ranking", appliedRankingQuery, exportController.signal); if (version === generation) status("已导出当前条件下全部匹配股票。"); }
    catch (error) { if (version === generation && !error.cancelled) status(error.message); }
    finally { if (version === generation) exportButton.disabled = false; }
  });
  const status = message => { el("status").textContent = message; };
  const segmented = () => el("segment-mode").checked;
  function normalizeSegmentParameters(saved) {
    return Object.fromEntries(Object.entries(thresholdDefaults).map(([key, value]) => {
      const setting = saved?.[key];
      return [key, {
        value: typeof setting?.value === "number" && Number.isFinite(setting.value) && setting.value >= 0 ? setting.value : value,
        enabled: typeof setting?.enabled === "boolean" ? setting.enabled : true
      }];
    }));
  }
  try {
    const saved = JSON.parse(localStorage.getItem(segmentParametersKey));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      for (const [id, settings] of Object.entries(saved)) {
        if (/^(sh|sz|bj):[0-9]{6}$/.test(id)) segmentParameters.set(id, normalizeSegmentParameters(settings));
      }
    }
  } catch (error) {
    // Malformed preferences fall back to defaults; blocked storage still permits session memory.
    segmentStorageAvailable = error instanceof SyntaxError;
  }
  function parameterNote() {
    el("parameter-note").textContent = segmentStorageAvailable
      ? "阈值与启用状态按参考指数自动保存在当前浏览器；点击指数立即执行，修改参数后可点击“生成分段”或再次点击该指数。"
      : "当前浏览器无法保存参数，本次打开页面内仍会记忆各指数设置；点击指数立即执行。";
  }
  function restoreSegmentParameters() {
    parameterSearch?.setBoard(selectedBoardId);
    const settings = normalizeSegmentParameters(segmentParameters.get(selectedBoardId));
    for (const key of Object.keys(thresholdDefaults)) {
      el("threshold-" + key).value = settings[key].value;
      el("trigger-" + key).checked = settings[key].enabled;
      el("threshold-" + key).disabled = !settings[key].enabled;
    }
    parameterNote();
  }
  function rememberSegmentParameters() {
    const id = selectedBoardId;
    if (!id) return;
    const settings = normalizeSegmentParameters(segmentParameters.get(id));
    for (const key of Object.keys(thresholdDefaults)) {
      const value = el("threshold-" + key).valueAsNumber;
      // Keep the last valid value while the user clears or partially edits a number.
      if (Number.isFinite(value) && value >= 0) settings[key].value = value;
      settings[key].enabled = el("trigger-" + key).checked;
    }
    segmentParameters.set(id, settings);
    try {
      localStorage.setItem(segmentParametersKey, JSON.stringify(Object.fromEntries(segmentParameters)));
      segmentStorageAvailable = true;
    } catch { segmentStorageAvailable = false; }
    parameterNote();
  }
  parameterNote();
  const periodData = window.createPeriodData({ root: el("period-progress"), request, onRetry: () => {
    if (segmentData && !segmentDirty && segmented()) loadSegmentPeriods();
    comparison.reloadOverall();
    if (rankingMode === "period") schedule();
  } });
  const comparison = window.createPeriodComparison({ root: el("comparison"), request,
    getScope: () => state.scope === "all" ? { codes: null, label: "全市场" } : getScope(),
    onStale: refresh, esc, year, today, fields, format, periodData });
  parameterSearch = window.createSegmentSearch({ root: el("parameter-search"), request, esc,
    getContext() {
      if (!segmented() || !selectedBoardId) throw new Error("请先选择参考指数。");
      if (!ready || building) throw new Error("请等待全市场行情准备完成后搜索。");
      if (el("days").value === "custom") readCustomDates();
      const thresholds = {};
      for (const key of Object.keys(thresholdDefaults)) {
        const input = el("threshold-" + key), enabled = el("trigger-" + key).checked;
        if (enabled && (!input.checkValidity() || !Number.isFinite(input.valueAsNumber))) throw new Error("请先填写有效的当前阈值，用于与搜索结果对照。");
        thresholds[key] = enabled ? input.valueAsNumber : null;
      }
      return { boardId: selectedBoardId, days: state.days, start: state.start, end: state.end, version: marketVersion, thresholds };
    },
    async onApply(thresholds, source) {
      for (const key of Object.keys(thresholdDefaults)) {
        const enabled = thresholds[key] !== null;
        el("trigger-" + key).checked = enabled;
        el("threshold-" + key).disabled = !enabled;
        if (enabled) el("threshold-" + key).value = thresholds[key];
      }
      rememberSegmentParameters();
      dirtySegments(true);
      return await generateSegments(false, source);
    }
  });
  el("find-parameters").addEventListener("click", () => parameterSearch.open());
  function renderBoards() {
    const search = SearchUtils.normalizeSearch(el("board-search").value);
    const categories = new Map();
    for (const board of boardList) {
      if (!SearchUtils.matchesSearch(board, search, ["name", "code", "category", "aliases", "searchKeys"])) continue;
      if (!categories.has(board.category)) categories.set(board.category, []);
      categories.get(board.category).push(board);
    }
    for (const category of ["沪市指数", "深市指数"]) {
      if (!categories.has(category)) continue;
      const boards = categories.get(category);
      categories.delete(category);
      categories.set(category, boards);
    }
    const tile = board => `<div class="segment-board-choice"><button type="button" class="segment-board-tile" data-board-id="${esc(board.id)}" aria-pressed="${board.id === selectedBoardId}"><span class="segment-board-name">${esc(board.name)}</span><span class="segment-board-meta"><span>${esc(board.code)}</span>${board.hasDailyData ? "" : '<span class="segment-board-missing">缺日线</span>'}</span></button><button type="button" class="board-favorite" data-favorite-board="${esc(board.id)}" aria-label="${favoriteBoards.has(board.id) ? "取消收藏" : "收藏"}${esc(board.name)}" aria-pressed="${favoriteBoards.has(board.id)}">${favoriteBoards.has(board.id) ? "★" : "☆"}</button></div>`;
    const matched = new Map([...categories.values()].flat().map(board => [board.id, board]));
    const favorites = [...favoriteBoards].map(id => matched.get(id)).filter(Boolean);
    const favoriteHTML = favorites.length ? `<section class="segment-board-group board-favorites" aria-label="常用指数"><h4>常用指数 <span>${favorites.length}</span></h4><div class="segment-board-grid">${favorites.map(tile).join("")}</div></section>` : "";
    const otherHTML = [...categories].map(([category, boards]) => {
      const remaining = boards.filter(board => !favoriteBoards.has(board.id));
      return remaining.length ? `<section class="segment-board-group" aria-label="${esc(category)}"><h4>${esc(category)} <span>${remaining.length}</span></h4><div class="segment-board-grid">${remaining.map(tile).join("")}</div></section>` : "";
    }).join("");
    el("board").innerHTML = favoriteHTML + otherHTML || '<p class="section-note segment-board-empty">没有匹配的参考指数，请调整名称或代码搜索。</p>';
    const count = [...categories.values()].reduce((total, boards) => total + boards.length, 0);
    el("board-count").textContent = `显示 ${number(count)} / ${number(boardList.length)} 个指数`;
    el("board").scrollTop = 0;
    syncBoardSelection();
  }
  function syncBoardSelection() {
    const selected = boardList.find(board => board.id === selectedBoardId);
    window.KlineDataStatus?.setContext({ board: selectedBoardId });
    el("board-selection").textContent = selected
      ? `已选参考指数：${selected.name} · ${selected.code}${selected.hasDailyData ? "" : " · 缺日线"}`
      : "点击参考指数即可生成分段。";
    for (const button of el("board").querySelectorAll("[data-board-id]")) {
      const pressed = String(button.dataset.boardId === selectedBoardId);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    }
  }
  async function loadBoards() {
    if (boardsLoading) return;
    boardsLoading = true;
    el("board").setAttribute("aria-busy", "true");
    el("board-reload").disabled = true;
    el("board-status").textContent = "正在读取沪深北及板块指数列表…";
    try {
      const data = await request("/api/board-indices");
      boardList = data.indices;
      boardsLoaded = true;
      const previous = selectedBoardId;
      if (!boardList.some(board => board.id === selectedBoardId)) selectedBoardId = "";
      renderBoards();
      if (previous && previous !== selectedBoardId) { restoreSegmentParameters(); dirtySegments(); }
      el("board-status").textContent = `${boardList.length} 个通达信指数 · 主要指数优先显示 · 同名指数可按市场代码区分${data.meta?.warnings?.length ? " · " + data.meta.warnings.join(" ") : ""}`;
    } catch (error) {
      el("board-status").textContent = error.message + " 可点击“刷新指数列表”重试。";
      if (!boardsLoaded) el("board").innerHTML = '<p class="section-note segment-board-empty">指数列表暂未加载，请点击“刷新指数列表”。</p>';
    }
    finally { boardsLoading = false; el("board-reload").disabled = false; el("board").setAttribute("aria-busy", "false"); }
  }
  function dirtySegments(preserveSearch = false) {
    if (!preserveSearch) parameterSearch?.invalidate();
    pendingBoardExecution = false;
    comparison.setSegments(null);
    clearTimeout(scopeTimer);
    segmentDirty = true;
    segmentLoading = false;
    segmentVersion++;
    segmentController?.abort(); summaryController?.abort();
    el("generate").disabled = building;
    el("all-segments").hidden = true;
    if (segmented()) {
      invalidate();
      el("results").hidden = true;
      el("segment-output").hidden = true;
      el("segment-status").textContent = "参数尚未应用，请点击“生成分段”。";
      if (!building) { status("请选择参考指数和阈值，生成日期分段。"); root.setAttribute("aria-busy", "false"); }
    }
  }
  function readCustomDates() {
    if (!el("start").value || !el("end").value || !el("start").checkValidity() || !el("end").checkValidity() || el("start").value > el("end").value) throw new Error("请选择今年以内、截至今天且起止顺序正确的日期。");
    state.start = el("start").value;
    state.end = el("end").value;
  }
  function renderSegments() {
    const data = segmentData, labels = { up: "上涨超阈值", down: "下跌超阈值", amplitude: "振幅超阈值" };
    el("segment-range").textContent = `基础范围 ${data.baseStart} — ${data.baseEnd}；实际分段 ${data.start} — ${data.end}（${data.tradingDays}个交易日）。参考指数日线截至 ${data.boardDataEnd}，30分钟行情截至 ${data.marketDataEnd}。`;
    el("segment-applied").textContent = `已应用：${data.board.name} ${data.board.code} · ` + Object.entries(data.thresholds).filter(([, v]) => v !== null).map(([k, v]) => `${({up:"上涨",down:"下跌",amplitude:"振幅"})[k]} > ${v}%`).join(" / ");
    el("segment-rows").innerHTML = data.segments.map(row => `<tr class="${row.id === selectedSegment.id ? "selected-stat-slot" : ""}"><th scope="row"><button type="button" class="text-button" data-segment-id="${row.id}" aria-pressed="${row.id === selectedSegment.id}">第${row.number}段</button></th><td>${row.start} — ${row.end}</td><td>${row.tradingDays}</td><td>${esc(row.triggerDate || "—")}</td><td class="${tone("avgReturn", row.change)}">${format("avgReturn", row.change)}</td><td>${format("avgAmplitude", row.amplitude)}</td><td class="${periodView.tone("periodReturn", row.indexStats?.periodReturn)}">${periodView.format("periodReturn", row.indexStats?.periodReturn)}</td><td>${periodView.format("amplitude", row.indexStats?.amplitude)}</td><td class="${periodView.tone("avgReturn", row.periodSummary?.avgReturn)}">${periodView.format("avgReturn", row.periodSummary?.avgReturn)}</td><td>${row.reasons.map(key => labels[key]).join("、") || "尾段 · 尚未触发"}${row.uncertainDays ? ` · ${row.uncertainDays}日无法判断` : ""}</td></tr>`).join("");
    el("segment-issues").hidden = !data.issues.length;
    el("segment-issue-list").innerHTML = data.issues.map(issue => `<li>${issue.date}：${esc(issue.reason)}</li>`).join("");
    el("segment-status").textContent = `共${data.segments.length}段 · 下方展示全部分段汇总 · 个股排名选择第${selectedSegment.number}段${data.issues.length ? ` · ${data.issues.length}日无法判断阈值，请查看下方明细` : ""}`;
    el("segment-output").hidden = false;
  }
  function renderAllSegmentSummaries() {
    el("all-segments-title").textContent = `全部${segmentData.segments.length}段 · 区间概览与8个时段 · 股票范围${number(segmentData.scopeTotal)}只`;
    el("all-segment-tables").innerHTML = segmentData.segments.map(segment => `<section class="panel segment-summary" data-summary-card="${segment.id}"><div class="section-heading"><div><h3>第${segment.number}段 · ${segment.start} — ${segment.end}</h3><p class="section-note">${segment.tradingDays}个交易日${segment.uncertainDays ? ` · ${segment.uncertainDays}日无法判断分割阈值` : ""}</p></div><button type="button" class="btn" data-summary-segment="${segment.id}">查看本段排名</button></div>
      <h4 class="period-heading">${esc(segmentData.board.name)} · 指数整段表现</h4>${periodView.cards(segment.indexStats, periodView.indexFields)}${segment.indexStats?.reason ? `<p class="stats-padding section-note">${esc(segment.indexStats.reason)}</p>` : ""}
      <h4 class="period-heading">股票整段表现 · 每只完整覆盖股票等权</h4><div class="period-market"><p class="section-note" role="status">正在准备整段日线与复权统计…</p></div>
      <div class="period-following">${followingTable(segment)}</div>
      <h4 class="period-heading">区间30分钟K线合计 · 每根有效K线等权</h4>${periodView.cards(segment.overallSummary, overallFields)}
      <div class="table-scroll" tabindex="0" aria-label="第${segment.number}段时段汇总，可横向滚动"><table class="market-table"><thead><tr><th scope="col">时段</th><th scope="col">参与股票</th>${fields.map(([, label]) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>${segment.summary.map(row => `<tr data-summary-time="${row.slot}"><th scope="row"><button type="button" class="text-button" data-summary-segment="${segment.id}" data-summary-slot="${row.slot}">${row.slot}</button></th><td>${number(row.stocks)}</td>${cells(row)}</tr>`).join("")}</tbody></table></div></section>`).join("");
    syncSummarySelection();
    el("all-segments").hidden = false;
  }
  function followingTable(segment) {
    if (!segment.triggerDate) return '<p class="stats-padding section-note">尾段尚未触发，不计算触发后表现。</p>';
    const fields = [["periodReturn", "指数涨跌"], ["amplitude", "指数振幅"], ["avgReturn", "股票平均涨跌"], ["medianReturn", "股票中位涨跌"], ["upRate", "股票上涨占比"]];
    return `<h4 class="period-heading">触发后表现 · 基准收盘 ${segment.triggerDate}</h4><p class="stats-padding section-note">触发日不计入观察天数，按后续1、3、6、10个共同交易日计算，可跨越分段与基础日期范围；仅使用今年已收盘数据。股票须完整覆盖对应区间及触发日复权收盘。</p><div class="table-scroll" tabindex="0" aria-label="第${segment.number}段触发后表现，可横向滚动"><table class="market-table followup-table"><thead><tr><th>触发后</th><th>观察日期</th>${fields.map(([, label]) => `<th>${label}</th>`).join("")}<th>完整覆盖 / 总股票</th><th>观察状态</th></tr></thead><tbody>${(segment.following || []).map(row => {
      const values = { ...row.indexStats, ...row.stockSummary };
      const note = !row.complete ? `未满${row.horizon}个交易日，已观察${row.observedDays}日` : row.error || (row.stockSummary ? `排除${number(row.stockSummary.scopeTotal - row.stockSummary.stocks)}只` : "股票统计准备中…");
      return `<tr data-followup-horizon="${row.horizon}"><th scope="row">${row.horizon}个交易日</th><td>${row.start ? `${row.start} — ${row.end}` : "暂无后续交易日"}</td>${fields.map(([key]) => `<td class="${periodView.tone(key, values[key])}">${periodView.format(key, values[key])}</td>`).join("")}<td>${row.stockSummary ? `${number(row.stockSummary.stocks)} / ${number(row.stockSummary.scopeTotal)}` : "—"}</td><td>${esc(note)}${row.complete && row.indexStats?.reason ? " · 指数：" + esc(row.indexStats.reason) : ""}</td></tr>`;
    }).join("")}</tbody></table></div>`;
  }
  async function loadSegmentPeriods() {
    summaryController?.abort(); summaryController = new AbortController();
    const signal = summaryController.signal;
    const data = segmentData, version = segmentVersion, token = ++periodSummaryGeneration;
    const codes = state.scope === "list" ? [...getScope().codes] : null;
    const current = () => token === periodSummaryGeneration && version === segmentVersion && !segmentDirty && segmented();
    for (const node of el("all-segment-tables").querySelectorAll(".period-market")) node.innerHTML = '<p class="section-note" role="status">正在准备整段日线与复权统计…</p>';
    data.segments.forEach((segment, i) => {
      delete segment.periodSummary;
      for (const row of segment.following || []) { delete row.stockSummary; delete row.error; }
      el("all-segment-tables").children[i].querySelector(".period-following").innerHTML = followingTable(segment);
    });
    renderSegments();
    try {
      const periodVersion = await periodData.prepare(data.version);
      if (!current()) return;
      const pending = data.segments.map((segment, i) => ({ segment, i, range: segment }));
      data.segments.forEach((segment, i) => {
        for (const follow of segment.following || []) if (follow.complete) pending.push({ segment, i, range: follow, follow });
      });
      // Small batches keep long, densely triggered ranges responsive.
      for (let offset = 0; offset < pending.length; offset += 24) {
        const batch = pending.slice(offset, offset + 24);
        const response = await request("/api/period-stats/query", { method: "POST", signal, body: { version: data.version, periodVersion, codes, ranges: batch.map(({ range: { start, end } }) => ({ start, end })) } });
        if (!current()) return;
        batch.forEach(({ segment, i, follow }, j) => {
          const p = response.periods[j], card = el("all-segment-tables").children[i];
          if (follow) {
            follow.stockSummary = p.summary;
            card.querySelector(".period-following").innerHTML = followingTable(segment);
          } else {
            segment.periodSummary = p.summary;
            card.querySelector(".period-market").innerHTML = periodView.cards(p.summary, periodView.summaryFields) + `<p class="section-note">${number(p.excluded)}只覆盖不足，未计入整段汇总与排名。首日前收盘至末日收盘，包含隔夜收益；按 Tushare 因子复权。查看本段整段排名可展开不足明细。</p>`;
          }
        });
        renderSegments();
      }
    } catch (error) {
      if (!current() || error.cancelled) return;
      data.segments.forEach((segment, i) => {
        const card = el("all-segment-tables").children[i];
        if (!segment.periodSummary) card.querySelector(".period-market").innerHTML = `<p class="section-note">${esc(error.message)} 可点击“重试区间统计”。</p>`;
        for (const row of segment.following || []) if (row.complete && !row.stockSummary) row.error = error.message + " 可重试区间统计。";
        card.querySelector(".period-following").innerHTML = followingTable(segment);
      });
    }
  }
  function syncSummarySelection() {
    for (const card of el("all-segment-tables").children) {
      const chosen = card.dataset.summaryCard === selectedSegment?.id;
      card.classList.toggle("selected-summary", chosen);
      for (const row of card.querySelectorAll("[data-summary-time]")) row.classList.toggle("selected-stat-slot", chosen && row.dataset.summaryTime === state.slot);
      for (const button of card.querySelectorAll("[data-summary-segment]")) button.setAttribute("aria-pressed", String(chosen && (!button.dataset.summarySlot || button.dataset.summarySlot === state.slot)));
    }
  }
  function scopeUpdate() {
    comparison.scopeChanged();
    state.page = 1;
    if (segmented() && ready && !building && (segmentLoading || (segmentData && !segmentDirty))) {
      invalidate();
      clearTimeout(scopeTimer);
      const version = ++segmentVersion;
      segmentLoading = segmentDirty = true;
      el("all-segments").hidden = el("results").hidden = el("segment-output").hidden = true;
      el("generate").disabled = true;
      el("segment-status").textContent = "正在更新所有分段的股票范围…";
      scopeTimer = setTimeout(() => { if (version === segmentVersion) generateSegments(true); }, 250);
    } else schedule(250);
  }
  async function generateSegments(preserve = false, source = {}) {
    segmentController?.abort(); segmentController = new AbortController();
    const signal = segmentController.signal;
    if (!segmented() || building || !ready) { el("segment-status").textContent = "请等待全市场统计准备完成，再生成分段。"; return; }
    let payload;
    try {
      if (!selectedBoardId) throw new Error("请先选择参考指数。");
      if (el("days").value === "custom") readCustomDates();
      const thresholds = {};
      for (const key of ["up", "down", "amplitude"]) {
        const input = el("threshold-" + key), enabled = el("trigger-" + key).checked;
        if (enabled && (!input.checkValidity() || !Number.isFinite(Number(input.value)))) throw new Error("启用的阈值必须填写非负有限百分比。");
        thresholds[key] = enabled ? Number(input.value) : null;
      }
      if (Object.values(thresholds).every(value => value === null)) throw new Error("至少启用一个分割条件。");
      payload = { ...source, boardId: selectedBoardId, thresholds, days: state.days, start: state.start, end: state.end,
        includeSummaries: true, codes: state.scope === "list" ? getScope().codes : null };
      rememberSegmentParameters();
    } catch (error) { el("segment-status").textContent = error.message; return; }
    const previous = preserve ? selectedSegment?.id : null, version = ++segmentVersion;
    invalidate();
    segmentLoading = true;
    segmentDirty = true;
    el("generate").disabled = true;
    el("results").hidden = el("segment-output").hidden = el("all-segments").hidden = true;
    el("segment-status").textContent = "正在读取参考指数日线并计算全部分段汇总…";
    root.setAttribute("aria-busy", "true");
    try {
      const data = await request("/api/market-stats/segments", { method: "POST", body: payload, signal });
      if (version !== segmentVersion || !segmented()) return;
      segmentData = data;
      selectedSegment = data.segments.find(row => pendingRestoreRange && row.start === pendingRestoreRange.start && row.end === pendingRestoreRange.end) || data.segments.find(row => row.id === previous) || data.segments.at(-1);
      pendingRestoreRange = null;
      segmentDirty = false;
      state.page = 1;
      if (el("days").value !== "custom") { el("start").value = data.baseStart; el("end").value = data.baseEnd; }
      renderSegments();
      renderAllSegmentSummaries();
      loadSegmentPeriods();
      comparison.setSegments(data);
      schedule();
      return true;
    } catch (error) {
      if (version !== segmentVersion || error.cancelled) return;
      el("segment-status").textContent = error.message + " 请重试生成分段。";
      status("分段尚未生成。");
      if (error.status === 409) { ready = false; refresh(); }
      return false;
    } finally {
      if (version === segmentVersion) {
        segmentLoading = false;
        el("generate").disabled = building;
        root.setAttribute("aria-busy", "false");
      }
    }
  }
  function scopeNote() {
    const scope = getScope();
    el("scope-note").textContent = state.scope === "all" ? "覆盖通达信目录内全部 A 股，包含尚未打开过图表的股票。" : `${scope.label} · ${number(scope.codes.length)}只，包含左侧筛选后的所有分页。`;
    return scope;
  }
  function invalidate() {
    queryController?.abort(); exportController?.abort();
    exportButton.disabled = true;
    generation++;
    clearTimeout(timer);
    root.classList.add("stats-pending");
  }
  function schedule(delay = 0) {
    queuePreferenceSave();
    invalidate();
    scopeNote();
    if (!ready || building || root.hidden) return;
    if (segmented() && (segmentDirty || !selectedSegment)) {
      if (!segmentLoading) status("分段参数尚未应用，请生成分段后查看统计。");
      return;
    }
    status("正在计算所选范围…");
    const version = generation;
    timer = setTimeout(() => query(version), delay);
  }
  async function query(version) {
    queryController?.abort(); queryController = new AbortController();
    const signal = queryController.signal;
    root.setAttribute("aria-busy", "true");
    const payload = { ...state, codes: state.scope === "list" ? getScope().codes : null, pageSize: 60 };
    delete payload.scope;
    const isSegmentedQuery = segmented();
    if (isSegmentedQuery) Object.assign(payload, { start: selectedSegment.start, end: selectedSegment.end, version: segmentData.version });
    try {
      const data = await request("/api/market-stats/query", { method: "POST", body: payload, signal });
      if (version !== generation) return;
      result = data;
      resultSegmented = isSegmentedQuery;
      appliedRankingQuery = { ...payload, version: data.version };
      periodRanking = null;
      comparison.seedRange(data);
      if (rankingMode === "slot") state.page = data.page;
      issuesPage = 1;
      if (!segmented() && el("days").value !== "custom") {
        el("start").value = data.start;
        el("end").value = data.end;
      }
      render();
      root.classList.remove("stats-pending");
      status(`${segmented() ? "全部" + segmentData.segments.length + "段汇总已显示 · 当前排名：第" + selectedSegment.number + "段 · " : ""}${data.start} — ${data.end} · 共同日历 ${data.tradingDays} 个交易日 · 完整计算结果`);
      el("results").hidden = false;
      if (focusRanking) { focusRanking = false; el("ranking-panel").scrollIntoView({ block: "start" }); }
      if (rankingMode === "period") {
        const periodVersion = await periodData.prepare(data.version);
        if (version !== generation) return;
        const dailyQuery = {
          start: data.start, end: data.end, version: data.version, periodVersion, codes: payload.codes,
          ...periodSort, search: state.search, page: state.page, pageSize: 60
        };
        const daily = await request("/api/period-stats/query", { method: "POST", signal, body: dailyQuery });
        if (version !== generation) return;
        periodRanking = daily;
        appliedRankingQuery = dailyQuery;
        state.page = daily.page;
        renderPeriodRanking();
      }
    } catch (error) {
      if (version !== generation || error.cancelled) return;
      const activeData = rankingMode === "period" ? periodRanking : result;
      if (activeData?.page) state.page = activeData.page;
      syncPagination();
      if (error.status === 409) { ready = false; refresh(); }
      else status(error.message + " 可点击“刷新统计”重试。");
    } finally {
      if (version === generation) root.setAttribute("aria-busy", "false");
    }
  }
  function syncPagination() {
    if (rankingMode === "period") {
      const data = periodRanking;
      const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
      el("prev").disabled = !data || data.page <= 1;
      el("next").disabled = !data || data.page >= pages;
      return;
    }
    const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
    el("prev").disabled = !result || result.page <= 1;
    el("next").disabled = !result || result.page >= pages;
  }
  function render() {
    if (!result) return;
    const hasSegment = segmented() && Boolean(selectedSegment);
    exportButton.disabled = rankingMode === "period";
    el("ranking-mode").value = rankingMode;
    el("slot").disabled = el("minimum").disabled = rankingMode === "period";
    el("summary-panel").hidden = hasSegment;
    el("selected-range").hidden = !hasSegment;
    if (hasSegment) {
      el("selected-range").textContent = `当前排名与覆盖 · 第${selectedSegment.number}段 · ${result.start} — ${result.end}`;
      syncSummarySelection();
    }
    const c = result.coverage;
    const validSlots = (result.summary || []).filter(row => Number.isFinite(row.avgReturn));
    const bestSlot = validSlots.length ? validSlots.reduce((a, b) => b.avgReturn > a.avgReturn ? b : a) : null;
    const worstSlot = validSlots.length ? validSlots.reduce((a, b) => b.avgReturn < a.avgReturn ? b : a) : null;
    const totalVol = (result.summary || []).reduce((sum, row) => sum + (Number.isFinite(row.totalVolume) ? row.totalVolume : 0), 0);
    const hasVol = (result.summary || []).some(row => Number.isFinite(row.totalVolume));
    const phaseMap = { "10:00": "开盘", "10:30": "延续", "11:00": "上午", "11:30": "午前", "13:30": "午后", "14:00": "中段", "14:30": "尾段", "15:00": "收盘" };
    el("macro-kpis").innerHTML = `
      <div class="stats-kpi-card"><span>有效参与样本</span><strong class="mono">${number(c.participating)} <small>/ ${number(c.total)}</small></strong><small>缺文件 ${number(c.missing)} · 无有效样本 ${number(c.empty + c.noSamples)} · 错误 ${number(c.error)}</small></div>
      <div class="stats-kpi-card"><span>全市场最强时段</span><strong class="mono ${bestSlot ? tone("avgReturn", bestSlot.avgReturn) : "flat"}">${bestSlot ? `${bestSlot.slot} ${phaseMap[bestSlot.slot] || ""} · ${format("avgReturn", bestSlot.avgReturn)}` : "—"}</strong><small>${bestSlot ? `上涨占比 ${format("upRate", bestSlot.upRate)} · 样本 ${number(bestSlot.count)} 根` : "暂无有效时段样本"}</small></div>
      <div class="stats-kpi-card"><span>全市场最弱时段</span><strong class="mono ${worstSlot ? tone("avgReturn", worstSlot.avgReturn) : "flat"}">${worstSlot ? `${worstSlot.slot} ${phaseMap[worstSlot.slot] || ""} · ${format("avgReturn", worstSlot.avgReturn)}` : "—"}</strong><small>${worstSlot ? `上涨占比 ${format("upRate", worstSlot.upRate)} · 样本 ${number(worstSlot.count)} 根` : "暂无有效时段样本"}</small></div>
      <div class="stats-kpi-card"><span>全天 8 时段总成交量</span><strong class="mono">${hasVol ? volume(totalVol) + "股" : "—"}</strong><small>${result.tradingDays} 个交易日 · 区间 ${esc(result.start)} — ${esc(result.end)}</small></div>`;
    el("coverage").innerHTML = `<div><span>本范围参与 / 总股票</span><strong>${number(c.participating)} <small>/ ${number(c.total)}</small></strong></div><div><span>成功 / 缺文件 / 无今年数据 / 错误</span><strong>${number(c.success)} / ${number(c.missing)} / ${number(c.empty)} / ${number(c.error)}</strong></div><div><span>所选日期无有效样本</span><strong>${number(c.noSamples)} <small>只</small></strong></div><div><span>各股行情截至日 · 最早 / 最晚</span><strong class="stats-asof">${c.earliestLastDate || "—"} / ${c.latestLastDate || "—"}</strong></div>`;
    const maxReturn = result.summary.reduce((max, row) => Math.max(max, Math.abs(row.avgReturn || 0)), 0);
    const rankingMaxReturn = result.ranking.reduce((max, row) => Math.max(max, Math.abs(row.avgReturn || 0)), 0);
    el("rhythm").innerHTML = result.summary.map(row => {
      const index = times.indexOf(row.slot);
      return `<button type="button" class="stats-rhythm-card ${heatTone(row.avgReturn, maxReturn)} ${row.slot === state.slot ? "is-selected" : ""}" data-stats-slot="${esc(row.slot)}" aria-pressed="${row.slot === state.slot}" aria-label="${slotStarts[index]}至${row.slot}，平均涨跌${format("avgReturn", row.avgReturn)}，上涨占比${format("upRate", row.upRate)}"><span>${slotStarts[index]}–${row.slot}</span><strong>${format("avgReturn", row.avgReturn)}</strong><small>${format("upRate", row.upRate)} 上涨 · ${number(row.stocks)} 只</small></button>`;
    }).join("");
    el("summary").innerHTML = result.summary.map((row, i) => `<tr class="${row.slot === state.slot ? "selected-stat-slot" : ""}"><th scope="row"><button type="button" class="text-button" data-stats-slot="${row.slot}" aria-keyshortcuts="${i + 1}" title="查看 ${row.slot} 排名（${i + 1}）" aria-pressed="${row.slot === state.slot}">${row.slot}</button></th><td>${number(row.stocks)}</td>${cells(row, maxReturn)}</tr>`).join("");
    el("slot").value = state.slot;
    el("ranking-title").textContent = (hasSegment ? `第${selectedSegment.number}段 · ` : "") + state.slot + " · 个股排名";
    el("ranking-count").textContent = number(result.total) + " 只符合条件";
    const heading = (key, label) => `<th scope="col" aria-sort="${state.sort === key ? state.order === "asc" ? "ascending" : "descending" : "none"}"><button type="button" data-stats-sort="${key}" title="按${label}排序">${label}${state.sort === key ? state.order === "asc" ? " ↑" : " ↓" : ""}</button></th>`;
    el("ranking-head").innerHTML = `<tr><th scope="col">排名</th>${heading("key", "股票代码")}${heading("name", "名称")}${fields.map(([key, label]) => heading(key, label)).join("")}</tr>`;
    el("ranking").innerHTML = result.ranking.length ? result.ranking.map((row, i) => `<tr><td>${(result.page - 1) * result.pageSize + i + 1}</td><td><button type="button" class="text-button" data-stats-stock="${esc(row.key)}" aria-label="打开 ${esc(row.name)} 图表">${esc(row.code)}</button></td><th scope="row">${esc(row.name)}</th>${cells(row, rankingMaxReturn)}</tr>`).join("") : '<tr><td colspan="12" class="stats-empty">没有符合条件的有效样本，可调整日期、股票范围或最少样本数。</td></tr>';
    const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
    el("page").textContent = `${result.page} / ${pages} 页 · 每页${result.pageSize}只`;
    el("prev").disabled = result.page === 1;
    el("next").disabled = result.page >= pages;
    el("issues-title").textContent = `数据覆盖明细 · ${number(c.issues.length)} 只需要留意`;
    renderIssues();
    if (rankingMode === "period") renderPeriodRanking();
    else {
      el("ranking-note").textContent = displayMode === "matrix"
        ? `点击矩阵单元格查看右栏下钻明细；点击股票名称或按 Enter 打开个股图表；当前按 ${state.slot} 排名`
        : "点击股票打开图表；点击列名排序，同值按样本数、代码排序";
      syncRankingDisplay();
    }
  }
  function matrixRows() {
    if (Array.isArray(result?.slotMatrix)) return result.slotMatrix;
    return (result?.ranking || []).map(row => ({
      key: row.key, code: row.code, name: row.name,
      slots: Object.fromEntries(times.map(t => [t, t === (result?.slot || state.slot) ? row : null]))
    }));
  }
  function matrixHeatTone(cell, metric, scaleMax) {
    const val = cell?.[metric];
    if (val === null || !Number.isFinite(val)) return "heat-empty";
    if (metric === "avgReturn") return heatTone(val, scaleMax);
    if (metric === "upRate") return heatTone(val - 50, scaleMax);
    const ratio = scaleMax > 0 ? val / scaleMax : 0;
    return ratio >= 0.7 ? "heat-amp-3" : ratio >= 0.35 ? "heat-amp-2" : ratio > 0 ? "heat-amp-1" : "heat-flat";
  }
  function formatMatrixValue(cell, metric) {
    const val = cell?.[metric];
    if (val === null || !Number.isFinite(val)) return "—";
    if (metric === "avgReturn") return (val > 0 ? "+" : "") + val.toFixed(2) + "%";
    if (metric === "upRate") return val.toFixed(1) + "%";
    return val.toFixed(2) + "%";
  }
  function syncRankingDisplay() {
    const isPeriod = rankingMode === "period";
    for (const button of el("display-toggle").querySelectorAll("[data-stats-display]")) {
      button.disabled = isPeriod;
      button.setAttribute("aria-pressed", String(!isPeriod && button.dataset.statsDisplay === displayMode));
    }
    el("matrix-layout").hidden = isPeriod || displayMode !== "matrix";
    el("ranking-table-wrap").hidden = !isPeriod && displayMode === "matrix";
    if (!isPeriod && displayMode === "matrix") renderMatrix();
  }
  function renderMatrix() {
    const rows = matrixRows();
    if (!rows.some(row => row.key === selectedMatrixKey)) selectedMatrixKey = rows[0]?.key || null;
    if (!times.includes(selectedMatrixSlot)) selectedMatrixSlot = state.slot;
    for (const button of el("matrix-layout").querySelectorAll("[data-matrix-metric]")) {
      button.setAttribute("aria-pressed", String(button.dataset.matrixMetric === matrixMetric));
    }
    el("matrix-sort").value = state.sort;
    el("matrix-order").textContent = state.order === "asc" ? "升序 ↑" : "降序 ↓";
    let scaleMax = 0;
    for (const row of rows) for (const t of times) {
      const val = row.slots?.[t]?.[matrixMetric];
      if (val !== null && Number.isFinite(val)) {
        scaleMax = Math.max(scaleMax, matrixMetric === "upRate" ? Math.abs(val - 50) : Math.abs(val));
      }
    }
    el("matrix-scale").innerHTML = matrixMetric === "avgAmplitude"
      ? `振幅较小 <span class="legend-ramp"><i class="heat-flat"></i><i class="heat-amp-1"></i><i class="heat-amp-2"></i><i class="heat-amp-3"></i></span> 振幅更大`
      : `${matrixMetric === "upRate" ? "低于50%" : "跌幅更大"} <span class="legend-ramp"><i class="heat-down-3"></i><i class="heat-down-2"></i><i class="heat-down-1"></i></span> <span class="legend-ramp"><i class="heat-flat"></i></span> <span class="legend-ramp"><i class="heat-up-1"></i><i class="heat-up-2"></i><i class="heat-up-3"></i></span> ${matrixMetric === "upRate" ? "高于50%" : "涨幅更大"}`;
    el("matrix-head").innerHTML = `<tr><th scope="col">股票</th>${times.map((t, idx) => `<th scope="col" class="${t === state.slot ? "is-active-col" : ""}"><button type="button" class="text-button" data-stats-slot="${t}" aria-pressed="${t === state.slot}" title="按 ${slotStarts[idx]}–${t} 时段排名"><strong>${t}</strong><small>${slotStarts[idx]}–${t}</small></button></th>`).join("")}</tr>`;
    const offset = (result.page - 1) * result.pageSize;
    el("matrix-body").innerHTML = rows.length ? rows.map((row, idx) => `<tr><th scope="row"><div class="matrix-stock-cell"><span class="matrix-rank">${offset + idx + 1}</span><button type="button" class="text-button matrix-stock-btn" data-stats-stock="${esc(row.key)}" aria-label="打开 ${esc(row.name)} 图表"><strong>${esc(row.name)}</strong><small>${esc(row.code)}</small></button></div></th>${times.map((t, slotIdx) => {
      const cell = row.slots?.[t] || null;
      const isSelected = row.key === selectedMatrixKey && t === selectedMatrixSlot;
      const toneClass = matrixHeatTone(cell, matrixMetric, scaleMax);
      const valText = formatMatrixValue(cell, matrixMetric);
      const label = `${row.name} ${slotStarts[slotIdx]}–${t}，${cell ? `平均涨跌 ${format("avgReturn", cell.avgReturn)}，上涨占比 ${format("upRate", cell.upRate)}，平均振幅 ${format("avgAmplitude", cell.avgAmplitude)}，${cell.count} 根` : "无有效样本"}`;
      return `<td class="${t === state.slot ? "is-active-col" : ""}"><button type="button" class="heat-cell ${toneClass}${isSelected ? " is-selected" : ""}" data-matrix-key="${esc(row.key)}" data-matrix-slot="${t}" aria-pressed="${isSelected}" aria-label="${esc(label)}">${valText}</button></td>`;
    }).join("")}</tr>`).join("") : '<tr><td colspan="9" class="stats-empty">没有符合条件的有效样本，可调整日期、股票范围或最少样本数。</td></tr>';
    renderMatrixDetail(rows);
  }
  function syncMatrixSelection() {
    for (const btn of el("matrix-body").querySelectorAll("button[data-matrix-key][data-matrix-slot]")) {
      const active = btn.dataset.matrixKey === selectedMatrixKey && btn.dataset.matrixSlot === selectedMatrixSlot;
      btn.classList.toggle("is-selected", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    renderMatrixDetail();
  }
  function renderMatrixDetail(rows = matrixRows()) {
    const detail = el("matrix-detail");
    const row = rows.find(item => item.key === selectedMatrixKey) || rows[0] || null;
    if (!row) {
      detail.innerHTML = `<div class="matrix-detail-empty"><h3>时段下钻明细</h3><p class="section-note">当前筛选条件下暂无个股样本，可调整日期、股票范围或最少样本数。</p></div>`;
      return;
    }
    const slot = times.includes(selectedMatrixSlot) ? selectedMatrixSlot : state.slot;
    const slotIdx = times.indexOf(slot);
    const cell = row.slots?.[slot] || null;
    const marketSlot = result.summary?.find(s => s.slot === slot) || null;
    const excess = cell?.avgReturn != null && marketSlot?.avgReturn != null ? cell.avgReturn - marketSlot.avgReturn : null;
    const peers = rows
      .map(item => ({ key: item.key, name: item.name, code: item.code, cell: item.slots?.[slot] || null }))
      .filter(item => item.cell && item.cell.avgReturn !== null && Number.isFinite(item.cell.avgReturn))
      .sort((a, b) => b.cell.avgReturn - a.cell.avgReturn || a.key.localeCompare(b.key))
      .slice(0, 5);
    const miniMax = times.reduce((max, t) => Math.max(max, Math.abs(row.slots?.[t]?.avgReturn || 0)), 0);
    const inBasket = Boolean(isInBasket?.(row.key));
    detail.innerHTML = `
      <div class="matrix-detail-head">
        <div>
          <h3>${esc(row.name)}</h3>
          <p class="matrix-detail-sub">${esc(row.code)} · ${slotStarts[slotIdx]}–${slot} · ${result.tradingDays} 个交易日</p>
        </div>
        <div class="matrix-detail-actions">
          ${onAddBasket ? `<button type="button" class="btn matrix-basket-btn${inBasket ? " is-in-basket" : ""}" data-matrix-basket="${esc(row.key)}" aria-pressed="${inBasket}">${inBasket ? "✓ 在篮子" : "+ 篮子"}</button>` : ""}
          <button type="button" class="btn primary" data-stats-stock="${esc(row.key)}">打开精研 ›</button>
        </div>
      </div>
      <div class="matrix-detail-hero">
        <span>时段平均涨跌</span>
        <strong class="${cell ? tone("avgReturn", cell.avgReturn) : "flat"}">${cell ? format("avgReturn", cell.avgReturn) : "—"}</strong>
        <small>${cell ? `等权 · ${number(cell.count)} 个有效样本 · 涨 ${number(cell.up)} / 跌 ${number(cell.down)} / 平 ${number(cell.flat)}` : "该时段暂无有效样本"}</small>
      </div>
      <div class="matrix-detail-stats">
        <div><span>上涨占比</span><b class="${cell?.upRate != null ? (cell.upRate > 50 ? "up" : cell.upRate < 50 ? "down" : "") : "flat"}">${cell ? format("upRate", cell.upRate) : "—"}</b></div>
        <div><span>平均振幅</span><b>${cell ? format("avgAmplitude", cell.avgAmplitude) : "—"}</b></div>
        <div><span>总成交量</span><b>${cell ? format("totalVolume", cell.totalVolume) : "—"}</b></div>
        <div><span>相对市场超额</span><b class="${excess === null ? "flat" : excess > 0 ? "up" : excess < 0 ? "down" : ""}">${excess === null ? "—" : (excess > 0 ? "+" : "") + excess.toFixed(2) + " 百分点"}</b></div>
      </div>
      <div class="matrix-detail-profile">
        <div class="matrix-detail-section-title"><span>全天 8 时段表现</span><small>${esc(row.name)}</small></div>
        <div class="matrix-mini-grid">${times.map((t, i) => {
          const item = row.slots?.[t] || null;
          return `<button type="button" class="matrix-mini-cell ${matrixHeatTone(item, "avgReturn", miniMax)}${t === slot ? " is-selected" : ""}" data-matrix-key="${esc(row.key)}" data-matrix-slot="${t}" aria-pressed="${t === slot}" title="${slotStarts[i]}–${t}"><span>${t}</span><b>${formatMatrixValue(item, "avgReturn")}</b></button>`;
        }).join("")}</div>
      </div>
      <div class="matrix-detail-peers">
        <div class="matrix-detail-section-title"><span>本页同时段前 5</span><small>${slot}</small></div>
        ${peers.length ? `<div class="matrix-peer-list">${peers.map((peer, i) => `<button type="button" class="matrix-peer-row${peer.key === row.key ? " is-current" : ""}" data-matrix-key="${esc(peer.key)}" data-matrix-slot="${slot}"><i>${String(i + 1).padStart(2, "0")}</i><span>${esc(peer.name)}</span><b class="${tone("avgReturn", peer.cell.avgReturn)}">${format("avgReturn", peer.cell.avgReturn)}</b></button>`).join("")}</div>` : '<p class="section-note">本页该时段暂无有效样本。</p>'}
      </div>`;
  }
  function renderPeriodRanking() {
    exportButton.disabled = !periodRanking;
    const data = periodRanking;
    el("ranking-title").textContent = (segmented() && selectedSegment ? `第${selectedSegment.number}段 · ` : "") + "整段表现 · 个股排名";
    el("ranking-note").textContent = "首日前收盘至末日收盘，含隔夜收益；价格按 Tushare 因子复权。仅完整覆盖股票参与，同值按代码排序。1–8 切回30分钟时段。";
    const heading = (key, label) => `<th scope="col" aria-sort="${periodSort.sort === key ? periodSort.order === "asc" ? "ascending" : "descending" : "none"}"><button type="button" data-stats-sort="${key}">${label}${periodSort.sort === key ? periodSort.order === "asc" ? " ↑" : " ↓" : ""}</button></th>`;
    el("ranking-head").innerHTML = `<tr><th scope="col">排名</th>${heading("key", "股票代码")}${heading("name", "名称")}${periodView.rankingFields.map(([key, label]) => heading(key, label)).join("")}</tr>`;
    el("ranking-count").textContent = data ? number(data.total) + " 只符合条件" : "正在准备整段统计…";
    el("ranking").innerHTML = data?.ranking.length ? data.ranking.map((row, i) => `<tr><td>${(data.page - 1) * data.pageSize + i + 1}</td><td><button type="button" class="text-button" data-stats-stock="${esc(row.key)}" aria-label="打开 ${esc(row.name)} 图表">${esc(row.code)}</button></td><th scope="row">${esc(row.name)}</th>${periodView.rankingFields.map(([key]) => `<td class="${periodView.tone(key, row[key])}" title="${esc(row[key])}">${periodView.format(key, row[key])}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="11" class="stats-empty">${data ? "没有符合条件且完整覆盖的股票，请查看覆盖不足明细或调整日期、股票范围。" : "正在准备日线与复权数据，分钟统计可继续查看。"}</td></tr>`;
    const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
    el("page").textContent = data ? `${data.page} / ${pages} 页 · 每页${data.pageSize}只` : "等待区间数据";
    el("prev").disabled = !data || data.page === 1;
    el("next").disabled = !data || data.page >= pages;
    el("coverage").innerHTML = data ? periodView.cards(data.summary, periodView.summaryFields) : '<p class="section-note">整段覆盖情况正在准备…</p>';
    syncRankingDisplay();
    renderIssues();
  }
  function renderIssues() {
    const whole = rankingMode === "period", issues = whole ? periodRanking?.issues || [] : result.coverage.issues, pages = Math.max(1, Math.ceil(issues.length / 100));
    el("issues-title").textContent = whole ? `整段覆盖不足 · ${periodRanking ? number(issues.length) + "只未计入" : "正在准备"}` : `数据覆盖明细 · ${number(issues.length)} 只需要留意`;
    el("issues-note").textContent = whole ? "缺少任一交易日日线、首日前收盘或复权因子，均不计入整段汇总和排名；不补零。" : "明细包含缺文件、无样本、读取错误和不完整K线。数据截至日是该股票今年本地行情的实际最后日期。";
    el("issues-head").innerHTML = `<tr><th>股票</th><th>状态 / 原因</th>${whole ? "" : "<th>略过K线</th><th>数据截至</th>"}</tr>`;
    el("issues-rows").innerHTML = issues.slice((issuesPage - 1) * 100, issuesPage * 100).map(row => `<tr><th scope="row">${esc(row.code)} ${esc(row.name)}</th><td>${esc(row.reason)}</td>${whole ? "" : `<td>${number(row.incompleteBars)}</td><td>${row.dataEnd || "—"}</td>`}</tr>`).join("") || `<tr><td colspan="${whole ? 2 : 4}" class="stats-empty">${whole && !periodRanking ? "正在准备覆盖明细…" : "本范围无覆盖不足记录。"}</td></tr>`;
    el("issues-page").textContent = `${issuesPage} / ${pages} 页`;
    el("issues-prev").disabled = issuesPage === 1;
    el("issues-next").disabled = issuesPage >= pages;
  }
  function showProgress(job) {
    el("progress-bar").max = Math.max(1, job.total);
    el("progress-bar").value = job.processed;
    el("progress-text").textContent = `${number(job.processed)} / ${number(job.total)} 只 · 成功 ${job.success} · 缺文件 ${job.missing} · 无数据 ${job.empty} · 错误 ${job.error} · 复用缓存 ${job.cached}${job.current ? " · " + job.current.name : ""}`;
  }
  function failBuild(error) {
    building = ready = false;
    el("refresh").disabled = false;
    root.setAttribute("aria-busy", "false");
    status(error.message + " 点击“刷新统计”可继续，已完成的股票会复用缓存。");
  }
  async function checkJob(id) {
    try {
      const job = await request("/api/market-stats/jobs/" + encodeURIComponent(id));
      showProgress(job);
      if (job.status === "failed") throw new Error(job.message);
      if (job.status === "complete") {
        marketVersion = job.id;
        building = false;
        ready = true;
        comparison.setReady(true);
        el("refresh").disabled = false;
        el("progress").hidden = true;
        root.setAttribute("aria-busy", "false");
        el("generate").disabled = false;
        if (segmented() && pendingBoardExecution) {
          pendingBoardExecution = false;
          generateSegments();
        } else if (segmented() && segmentData && !segmentDirty) generateSegments(true);
        else schedule();
      } else poll = setTimeout(() => checkJob(id), 1000);
    } catch (error) { failBuild(error); }
  }
  async function refresh() {
    if (building) return;
    parameterSearch?.invalidate("行情正在刷新，请准备完成后重新搜索。");
    marketVersion = null;
    started = building = true;
    ready = false;
    comparison.setReady(false);
    periodData.reset();
    periodSummaryGeneration++;
    summaryController?.abort();
    periodRanking = null;
    comparison.setSegments(null);
    segmentVersion++;
    segmentController?.abort(); summaryController?.abort();
    clearTimeout(scopeTimer);
    if (segmented() && segmentLoading) pendingBoardExecution = true;
    segmentLoading = false;
    el("generate").disabled = true;
    if (segmented()) el("segment-output").hidden = el("all-segments").hidden = true;
    invalidate();
    el("results").hidden = true;
    clearTimeout(poll);
    el("refresh").disabled = true;
    el("progress").hidden = false;
    el("progress-bar").value = 0;
    el("progress-text").textContent = "准备计算…";
    root.setAttribute("aria-busy", "true");
    status("正在检查全市场本地数据。首次计算需要数分钟；可切回个股图表继续浏览。");
    try {
      const job = await request("/api/market-stats/jobs", { method: "POST", body: {} });
      showProgress(job);
      await checkJob(job.id);
    } catch (error) { failBuild(error); }
  }
  const chooseSlot = slot => { rankingMode = "slot"; state.slot = slot; selectedMatrixSlot = slot; state.page = 1; schedule(); };
  root.addEventListener("click", event => {
    const segment = event.target.closest("[data-segment-id], [data-summary-segment]");
    if (segment && !segmentDirty && !building && !segmentLoading) {
      selectedSegment = segmentData.segments.find(row => row.id === (segment.dataset.segmentId || segment.dataset.summarySegment));
      if (segment.dataset.summarySlot) { rankingMode = "slot"; state.slot = segment.dataset.summarySlot; }
      focusRanking = Boolean(segment.dataset.summarySegment);
      state.page = 1;
      renderSegments();
      syncSummarySelection();
      schedule();
      return;
    }
    if (root.classList.contains("stats-pending") && event.target.closest(".table-scroll, #stats-matrix-layout")) return;
    const displayBtn = event.target.closest("[data-stats-display]");
    if (displayBtn && !displayBtn.disabled) {
      displayMode = displayBtn.dataset.statsDisplay;
      render();
      return;
    }
    const metricBtn = event.target.closest("[data-matrix-metric]");
    if (metricBtn) {
      matrixMetric = metricBtn.dataset.matrixMetric;
      renderMatrix();
      return;
    }
    const matrixBasket = event.target.closest("[data-matrix-basket]");
    if (matrixBasket) {
      onAddBasket?.(matrixBasket.dataset.matrixBasket);
      renderMatrixDetail();
      return;
    }
    const matrixCell = event.target.closest("[data-matrix-key][data-matrix-slot]");
    if (matrixCell) {
      selectedMatrixKey = matrixCell.dataset.matrixKey;
      selectedMatrixSlot = matrixCell.dataset.matrixSlot;
      syncMatrixSelection();
      return;
    }
    const slot = event.target.closest("[data-stats-slot]");
    if (slot) chooseSlot(slot.dataset.statsSlot);
    const sort = event.target.closest("[data-stats-sort]");
    if (sort) {
      const sorting = rankingMode === "period" ? periodSort : state;
      sorting.order = sorting.sort === sort.dataset.statsSort && sorting.order === "desc" ? "asc" : "desc";
      sorting.sort = sort.dataset.statsSort;
      state.page = 1;
      schedule();
    }
    const stock = event.target.closest("[data-stats-stock]");
    if (stock) openStock(stock.dataset.statsStock);
  });
  el("refresh").addEventListener("click", refresh);
  el("scope").addEventListener("change", () => { state.scope = el("scope").value; scopeUpdate(); });
  el("days").addEventListener("change", () => {
    const custom = el("days").value === "custom";
    for (const name of ["start", "end", "apply"]) el(name).disabled = !custom;
    if (!custom) { state.days = Number(el("days").value); state.start = state.end = null; state.page = 1; }
    dirtySegments();
    if (!segmented() && !custom) schedule();
  });
  el("apply").addEventListener("click", () => {
    try { readCustomDates(); } catch (error) { status(error.message); return; }
    state.page = 1;
    dirtySegments();
    if (!segmented()) schedule();
  });
  el("segment-mode").addEventListener("change", () => {
    el("segment-controls").hidden = !segmented();
    dirtySegments();
    if (segmented()) { if (!boardsLoaded) loadBoards(); }
    else { state.page = 1; schedule(); }
  });
  el("board-search").addEventListener("input", renderBoards);
  el("board-reload").addEventListener("click", loadBoards);
  el("board").addEventListener("click", event => {
    const favorite = event.target.closest("[data-favorite-board]");
    if (favorite) {
      const id = favorite.dataset.favoriteBoard;
      if (favoriteBoards.has(id)) favoriteBoards.delete(id); else favoriteBoards.add(id);
      try { localStorage.setItem("kline30.favorite-indices.v1", JSON.stringify([...favoriteBoards])); }
      catch { el("board-status").textContent = "浏览器无法保存收藏，常用指数仅在本次页面内保留。"; }
      renderBoards(); return;
    }
    const button = event.target.closest("[data-board-id]");
    if (!button || (button.dataset.boardId === selectedBoardId && segmentLoading)) return;
    if (button.dataset.boardId !== selectedBoardId) {
      selectedBoardId = button.dataset.boardId;
      syncBoardSelection();
      restoreSegmentParameters();
    }
    dirtySegments();
    if (ready && !building) generateSegments();
    else {
      pendingBoardExecution = true;
      el("segment-status").textContent = "已选择参考指数，行情准备完成后将自动生成分段。";
      if (!building) refresh();
    }
  });
  for (const key of ["up", "down", "amplitude"]) {
    el("threshold-" + key).addEventListener("input", () => { rememberSegmentParameters(); dirtySegments(); });
    el("trigger-" + key).addEventListener("change", () => { el("threshold-" + key).disabled = !el("trigger-" + key).checked; rememberSegmentParameters(); dirtySegments(); });
  }
  for (const key of ["start", "end"]) el(key).addEventListener("input", () => { if (segmented()) dirtySegments(); });
  el("generate").addEventListener("click", () => generateSegments());
  el("matrix-body").addEventListener("keydown", event => {
    const btn = event.target.closest("button[data-matrix-key][data-matrix-slot]");
    if (!btn) return;
    if (event.key === "Enter") {
      event.preventDefault();
      openStock(btn.dataset.matrixKey);
      return;
    }
    const deltas = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const delta = deltas[event.key];
    if (!delta) return;
    const rows = matrixRows();
    const rowIdx = rows.findIndex(r => r.key === btn.dataset.matrixKey);
    const colIdx = times.indexOf(btn.dataset.matrixSlot);
    if (rowIdx < 0 || colIdx < 0) return;
    const nextRow = Math.max(0, Math.min(rows.length - 1, rowIdx + delta[0]));
    const nextCol = Math.max(0, Math.min(times.length - 1, colIdx + delta[1]));
    event.preventDefault();
    selectedMatrixKey = rows[nextRow].key;
    selectedMatrixSlot = times[nextCol];
    syncMatrixSelection();
    [...el("matrix-body").querySelectorAll("button[data-matrix-key][data-matrix-slot]")].find(item => item.dataset.matrixKey === selectedMatrixKey && item.dataset.matrixSlot === selectedMatrixSlot)?.focus({ preventScroll: false });
  });
  el("matrix-sort").addEventListener("change", () => { state.sort = el("matrix-sort").value; state.page = 1; schedule(); });
  el("matrix-order").addEventListener("click", () => { state.order = state.order === "desc" ? "asc" : "desc"; state.page = 1; schedule(); });
  el("slot").addEventListener("change", () => chooseSlot(el("slot").value));
  el("ranking-mode").addEventListener("change", () => { rankingMode = el("ranking-mode").value; state.page = 1; schedule(); });
  el("search").addEventListener("input", () => { state.search = el("search").value; state.page = 1; schedule(250); });
  el("search").addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape") { el("search").value = state.search = ""; state.page = 1; schedule(); el("search").blur(); }
  });
  el("minimum").addEventListener("input", () => {
    if (!el("minimum").checkValidity()) { invalidate(); status("最少样本数须为0至100000的整数。"); return; }
    state.minSamples = Number(el("minimum").value);
    state.page = 1;
    schedule(250);
  });
  function turnPage(delta) {
    const activeData = rankingMode === "period" ? periodRanking : result;
    const currentPage = activeData?.page || state.page;
    const pages = activeData ? Math.max(1, Math.ceil(activeData.total / activeData.pageSize)) : currentPage;
    const nextPage = Math.max(1, Math.min(pages, currentPage + delta));
    if (nextPage === currentPage && nextPage === state.page) return;
    const previousPage = state.page;
    state.page = nextPage;
    el("prev").disabled = true;
    el("next").disabled = true;
    schedule();
    if (!ready || building || root.hidden || (segmented() && (segmentDirty || !selectedSegment))) {
      state.page = previousPage;
      syncPagination();
    }
  }
  el("prev").addEventListener("click", () => turnPage(-1));
  el("next").addEventListener("click", () => turnPage(1));
  el("issues-prev").addEventListener("click", () => { issuesPage--; renderIssues(); });
  el("issues-next").addEventListener("click", () => { issuesPage++; renderIssues(); });
  function captureState(requireApplied = false) {
    if (requireApplied && (building || !ready)) throw new Error("请等待统计完成后保存方案。");
    if (requireApplied && (root.classList.contains("stats-pending") || root.getAttribute("aria-busy") === "true")) throw new Error("请等待当前查询应用完成后保存方案。");
    if (requireApplied && segmented() && segmentDirty) throw new Error("分段参数尚未应用，请生成分段后保存。");
    if (requireApplied && el("days").value === "custom" && (el("start").value !== state.start || el("end").value !== state.end)) throw new Error("日期尚未应用，请应用日期后保存。");
    const thresholds = Object.fromEntries(Object.keys(thresholdDefaults).map(key => [key, { value: el("threshold-" + key).valueAsNumber, enabled: el("trigger-" + key).checked }]));
    if (Object.values(thresholds).some(value => !Number.isFinite(value.value) || value.value < 0)) throw new Error("请填写有效分段阈值。");
    return { state: { ...state }, preset: el("days").value, boardId: selectedBoardId, segmentMode: segmented(), thresholds,
      selectedRange: selectedSegment ? { start: selectedSegment.start, end: selectedSegment.end } : null,
      rankingMode, displayMode, matrixMetric, periodSort: { ...periodSort }, searchSettings: parameterSearch.getSettings(), comparison: comparison.captureState(requireApplied) };
  }
  async function validateState(saved, { checkCatalog = true, requireEnabledConditions = true } = {}) {
    if (!saved || !saved.state || ![0,20,60,120].includes(saved.state.days) || !["all", "list"].includes(saved.state.scope)
      || !times.includes(saved.state.slot) || !["slot", "period"].includes(saved.rankingMode)
      || (saved.displayMode !== undefined && !["matrix", "table"].includes(saved.displayMode))
      || (saved.matrixMetric !== undefined && !["avgReturn", "upRate", "avgAmplitude"].includes(saved.matrixMetric))
      || !["asc", "desc"].includes(saved.state.order) || ![...fields.map(([key]) => key), "key", "name"].includes(saved.state.sort)
      || typeof saved.state.search !== "string" || saved.state.search.length > 200
      || !Number.isInteger(saved.state.minSamples) || saved.state.minSamples < 0 || saved.state.minSamples > 100000) throw new Error("方案统计设置无效。");
    const validDate = date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(year + "-") && date <= today && Number.isFinite(Date.parse(date)) && new Date(date + "T00:00:00Z").toISOString().slice(0,10) === date;
    if (!['0','20','60','120','custom'].includes(saved.preset) || (saved.preset === "custom" && (!validDate(saved.state.start) || !validDate(saved.state.end) || saved.state.start > saved.state.end))) throw new Error("方案日期无效或不属于当前年份。");
    if (!saved.thresholds || Object.keys(thresholdDefaults).some(key => typeof saved.thresholds[key]?.value !== "number" || !Number.isFinite(saved.thresholds[key].value) || saved.thresholds[key].value < 0 || typeof saved.thresholds[key].enabled !== "boolean") || typeof saved.segmentMode !== "boolean") throw new Error("方案阈值设置无效。");
    if (requireEnabledConditions && saved.segmentMode && !Object.values(saved.thresholds).some(value => value.enabled)) throw new Error("方案至少需要启用一个分段条件。");
    if (!saved.periodSort || !["asc", "desc"].includes(saved.periodSort.order) || ![...periodView.rankingFields.map(([key]) => key), "key", "name"].includes(saved.periodSort.sort)) throw new Error("方案整段排序无效。");
    const searchSettings = saved.searchSettings;
    if (!searchSettings || !["none", "holdout70"].includes(searchSettings.validation) || ![1,3,6,10].includes(searchSettings.horizon)
      || !Number.isInteger(searchSettings.minSamples) || searchSettings.minSamples < 1 || searchSettings.minSamples > 366) throw new Error("方案参数搜索设置无效。");
    let combinations = 1;
    for (const key of ["up", "down", "amplitude"]) {
      const spec = searchSettings.ranges?.[key];
      if (!spec || ["min", "max", "step"].some(field => typeof spec[field] !== "number" || !Number.isFinite(spec[field]) || spec[field] < 0)
        || spec.step <= 0 || spec.min > spec.max) throw new Error("方案参数搜索范围无效。");
      combinations *= Math.floor((spec.max - spec.min) / spec.step + 1e-9) + 2;
    }
    if (combinations - 1 > 50000) throw new Error("方案参数搜索组合超过50,000组。");
    if (saved.comparison?.compared) for (const range of [saved.comparison.a, saved.comparison.b]) if (!range || !validDate(range.start) || !validDate(range.end) || range.start > range.end) throw new Error("方案对比日期无效。");
    if (saved.boardId && (typeof saved.boardId !== "string" || !/^(sh|sz|bj):[0-9]{6}$/.test(saved.boardId))) throw new Error("方案参考指数无效。");
    if (checkCatalog && (saved.boardId || saved.segmentMode)) {
      const catalog = await request("/api/board-indices");
      if (!catalog.indices.some(board => board.id === saved.boardId)) throw new Error("方案中的参考指数已不存在，请修改方案。");
      boardList = catalog.indices; boardsLoaded = true;
    }
  }
  async function restoreState(saved, { activate = true } = {}) {
    invalidate(); dirtySegments(); comparison.setReady(false);
    Object.assign(state, saved.state, { page: 1 });
    rankingMode = saved.rankingMode; displayMode = saved.displayMode || "matrix"; matrixMetric = saved.matrixMetric || "avgReturn"; Object.assign(periodSort, saved.periodSort);
    el("days").value = saved.preset; el("scope").value = state.scope;
    el("start").value = state.start || year + "-01-01"; el("end").value = state.end || today;
    for (const name of ["start", "end", "apply"]) el(name).disabled = saved.preset !== "custom";
    el("search").value = state.search; el("minimum").value = state.minSamples;
    el("slot").value = state.slot; el("ranking-mode").value = rankingMode;
    el("slot").disabled = el("minimum").disabled = rankingMode === "period";
    selectedBoardId = saved.boardId || "";
    segmentParameters.set(selectedBoardId, normalizeSegmentParameters(saved.thresholds));
    restoreSegmentParameters(); rememberSegmentParameters();
    parameterSearch.restoreSettings(saved.searchSettings);
    el("segment-mode").checked = saved.segmentMode; el("segment-controls").hidden = !saved.segmentMode;
    if (saved.comparison?.a?.start && saved.comparison?.a?.end && saved.comparison?.b?.start && saved.comparison?.b?.end) comparison.restoreState(saved.comparison);
    renderBoards();
    pendingRestoreRange = saved.selectedRange;
    pendingBoardExecution = saved.segmentMode;
    if (!activate) return;
    if (!ready || building) { pendingBoardExecution = saved.segmentMode; if (!building) await refresh(); }
    else {
      comparison.setReady(true);
      if (saved.segmentMode) await generateSegments(); else schedule();
    }
    queuePreferenceSave();
  }
  function savePreferences() {
    if (!preferencesReady) return;
    try {
      const settings = captureState();
      // Date drafts remain separate from the dates used by the current query.
      const draft = { preset: settings.preset, start: el("start").value, end: el("end").value };
      if (settings.preset === "custom" && (!state.start || !state.end)) settings.preset = String(state.days);
      localStorage.setItem(preferencesKey, JSON.stringify({ version: 1, year, settings, draft, boardSearch: el("board-search").value }));
    } catch { /* Invalid drafts or unavailable storage retain the last valid preferences. */ }
  }
  function queuePreferenceSave() {
    if (!preferencesReady || preferenceSaveQueued) return;
    preferenceSaveQueued = true;
    queueMicrotask(() => { preferenceSaveQueued = false; savePreferences(); });
  }
  async function loadPreferences() {
    try {
      const value = JSON.parse(localStorage.getItem(preferencesKey));
      if (value?.version !== 1 || !value.settings || typeof value.settings !== "object") return;
      const saved = value.settings;
      if (value.year !== year) {
        saved.state.start = saved.state.end = null; saved.preset = String(saved.state.days);
        saved.comparison = {}; saved.selectedRange = null;
      }
      await validateState(saved, { checkCatalog: false, requireEnabledConditions: false });
      await restoreState(saved, { activate: false });
      if (typeof value.boardSearch === "string") el("board-search").value = value.boardSearch.slice(0, 200);
      if (value.year === year && value.draft?.preset === "custom") {
        el("days").value = "custom";
        for (const name of ["start", "end", "apply"]) el(name).disabled = false;
        for (const name of ["start", "end"]) if (typeof value.draft[name] === "string") el(name).value = value.draft[name];
      }
    } catch { /* Missing or invalid preferences keep the normal statistics defaults. */ }
    finally { preferencesReady = true; }
  }
  const preferencesLoaded = loadPreferences();
  for (const type of ["click", "input", "change"]) root.addEventListener(type, queuePreferenceSave);
  window.addEventListener("pagehide", savePreferences);
  window.addEventListener("beforeunload", savePreferences);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") savePreferences(); });
  return {
    captureState, validateState, restoreState,
    async activate() {
      await preferencesLoaded; scopeNote();
      if (segmented() && !boardsLoaded) await loadBoards();
      if (!started) { pendingBoardExecution = segmented() && Boolean(selectedBoardId); refresh(); }
      else if (ready) schedule();
    },
    scopeChanged() {
      const scope = scopeNote(), signature = scope.codes.join(",");
      if (signature === scopeSignature) return;
      scopeSignature = signature;
      if (started && state.scope === "list") scopeUpdate();
    },
    shortcut(key) {
      if (comparison.shortcut(key)) return true;
      if (key === "/") { el("search").focus(); el("search").select(); return true; }
      if (key === "r") { refresh(); return true; }
      if (key === "g" && segmented()) {
        if (ready && !building && !el("generate").disabled) el("generate").click();
        return true;
      }
      if (/^[1-8]$/.test(key)) {
        if (ready && !building && (!segmented() || !segmentDirty)) {
          focusRanking = true;
          chooseSlot(times[Number(key) - 1]);
        }
        return true;
      }
      if ((key === "[" || key === "]") && segmented()) {
        if (ready && !building && !segmentLoading && !segmentDirty && selectedSegment) {
          const index = segmentData.segments.findIndex(row => row.id === selectedSegment.id);
          const next = segmentData.segments[index + (key === "[" ? -1 : 1)];
          if (next) {
            selectedSegment = next;
            state.page = 1;
            focusRanking = true;
            renderSegments();
            syncSummarySelection();
            schedule();
          }
        }
        return true;
      }
      return false;
    },
    setRadarPane(pane = "matrix", { userAction = false } = {}) {
      root.dataset.radarPane = pane;
      if (pane === "segments") {
        if (!userAction && root.hidden) return;
        const wasSegmented = segmented();
        el("segment-mode").checked = true;
        el("segment-controls").hidden = false;
        if (!wasSegmented) {
          dirtySegments();
          queuePreferenceSave();
        }
        if (!boardsLoaded) void loadBoards();
      } else if (userAction && pane === "matrix") {
        const wasSegmented = segmented();
        el("segment-mode").checked = false;
        el("segment-controls").hidden = true;
        if (wasSegmented) {
          dirtySegments();
          if (result && !resultSegmented) {
            el("results").hidden = false;
            root.classList.remove("stats-pending");
            render();
            queuePreferenceSave();
          } else {
            state.page = 1;
            schedule();
          }
        }
      }
    },
    syncBasket() {
      if (result && displayMode === "matrix") renderMatrixDetail();
    },
    exitEditor: target => comparison.exitEditor(target)
  };
};
