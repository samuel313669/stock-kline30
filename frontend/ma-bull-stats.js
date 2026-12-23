/* Bullish moving-average alignment and pullback combination timeline statistics UI. */
(() => {
  "use strict";

  const STORAGE_KEY = "kline30.ma-bull-stats.v1";
  const SCOPE_LABELS = {
    all: "全部",
    board: "板块",
    industry: "行业",
    concept: "概念",
    style: "风格",
    list: "当前列表"
  };
  const GROUP_CATEGORIES = ["board", "industry", "concept", "style"];
  const MA_PRESETS = [
    { label: "5/10/20", periods: [5, 10, 20] },
    { label: "5/10/20/60", periods: [5, 10, 20, 60] },
    { label: "5/10/20/30/60", periods: [5, 10, 20, 30, 60] },
    { label: "10/20/60", periods: [10, 20, 60] },
    { label: "20/60/120", periods: [20, 60, 120] },
    { label: "5/10/20/60/120/250", periods: [5, 10, 20, 60, 120, 250] }
  ];
  const PB_PRESETS = [
    { id: "none", label: "不启用回踩", logic: "any", rules: [] },
    {
      id: "price-5",
      label: "价格回踩 MA5",
      logic: "any",
      rules: [{ kind: "price_to_ma", target: 5, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true }]
    },
    {
      id: "price-10",
      label: "价格回踩 MA10",
      logic: "any",
      rules: [{ kind: "price_to_ma", target: 10, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true }]
    },
    {
      id: "price-20",
      label: "价格回踩 MA20",
      logic: "any",
      rules: [{ kind: "price_to_ma", target: 20, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true }]
    },
    {
      id: "price-5-10-20",
      label: "价格回踩 MA5/10/20",
      logic: "any",
      rules: [
        { kind: "price_to_ma", target: 5, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true },
        { kind: "price_to_ma", target: 10, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true },
        { kind: "price_to_ma", target: 20, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true }
      ]
    },
    {
      id: "ma5-to-10",
      label: "MA5回踩MA10",
      logic: "any",
      rules: [{ kind: "ma_to_ma", fast: 5, target: 10, nearPct: 1.0, belowPct: 0.0, fromAbove: true }]
    },
    {
      id: "ma10-to-20",
      label: "MA10回踩MA20",
      logic: "any",
      rules: [{ kind: "ma_to_ma", fast: 10, target: 20, nearPct: 1.0, belowPct: 0.0, fromAbove: true }]
    },
    {
      id: "combo-ma5-price20",
      label: "MA5踩MA10 或 价踩MA20",
      logic: "any",
      rules: [
        { kind: "ma_to_ma", fast: 5, target: 10, nearPct: 1.0, belowPct: 0.0, fromAbove: true },
        { kind: "price_to_ma", target: 20, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true }
      ]
    }
  ];
  const COMPARE_PALETTE = ["#77aaff", "#c084fc", "#45c791", "#fb923c", "#f472b6"];

  function defaultState(initialAdjust = "qfq") {
    return {
      period: "day",
      adjust: ["qfq", "hfq", "none"].includes(initialAdjust) ? initialAdjust : "qfq",
      maType: "sma",
      maPeriods: [5, 10, 20, 60],
      requireCloseAbove: "none",
      slopeMode: "none",
      slopeDays: 1,
      pullbacks: [
        { kind: "price_to_ma", target: 10, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true }
      ],
      pullbackLogic: "any",
      pullbackRequireBull: true,
      days: 120,
      startDate: "",
      endDate: "",
      excludeSt: false,
      excludeBj: false,
      scopeType: "all",
      groupId: "",
      displayMode: "count",
      showBull: true,
      showBullPullback: true,
      showPullback: false,
      compareMetric: "bull",
      breakdownCategory: "board",
      breakdownSort: "bullCount",
      breakdownOrder: "desc",
      stockBucket: "bull",
      stockSort: "changePct",
      stockOrder: "desc"
    };
  }

  function validPullbackRule(rule) {
    if (!rule || typeof rule !== "object") return false;
    if (!["price_to_ma", "ma_to_ma"].includes(rule.kind)) return false;
    if (!Number.isInteger(rule.target) || rule.target < 1 || rule.target > 500) return false;
    if (!Number.isFinite(rule.nearPct) || rule.nearPct < 0 || rule.nearPct > 20) return false;
    if (!Number.isFinite(rule.belowPct) || rule.belowPct < 0 || rule.belowPct > 20) return false;
    if (typeof rule.fromAbove !== "boolean") return false;
    if (rule.kind === "price_to_ma") {
      return ["low_hold", "low", "close"].includes(rule.priceBasis);
    }
    return Number.isInteger(rule.fast) && rule.fast >= 1 && rule.fast < rule.target && rule.fast <= 499;
  }

  function validSavedState(value) {
    if (!value || typeof value !== "object") return false;
    const isIso = s => typeof s === "string" && (!s || /^\d{4}-\d{2}-\d{2}$/.test(s));
    return ["day", "week", "month"].includes(value.period)
      && ["qfq", "hfq", "none"].includes(value.adjust)
      && ["sma", "ema"].includes(value.maType)
      && Array.isArray(value.maPeriods) && value.maPeriods.length >= 1 && value.maPeriods.length <= 12
      && value.maPeriods.every(n => Number.isInteger(n) && n >= 1 && n <= 500)
      && ["none", "shortest", "longest"].includes(value.requireCloseAbove)
      && ["none", "longest", "all"].includes(value.slopeMode)
      && Number.isInteger(value.slopeDays) && value.slopeDays >= 1 && value.slopeDays <= 60
      && Array.isArray(value.pullbacks) && value.pullbacks.length <= 8 && value.pullbacks.every(validPullbackRule)
      && ["any", "all"].includes(value.pullbackLogic)
      && typeof value.pullbackRequireBull === "boolean"
      && Number.isInteger(value.days) && value.days >= 1 && value.days <= 1000
      && isIso(value.startDate) && isIso(value.endDate) && (!value.startDate || !value.endDate || value.startDate <= value.endDate)
      && typeof value.excludeSt === "boolean" && typeof value.excludeBj === "boolean"
      && Object.hasOwn(SCOPE_LABELS, value.scopeType)
      && typeof value.groupId === "string"
      && ["count", "rate"].includes(value.displayMode)
      && GROUP_CATEGORIES.includes(value.breakdownCategory);
  }

  function createMaBullStatistics({
    root,
    request,
    getScope = () => ({ codes: [], label: "全部" }),
    getGroups = () => ({ board: [], industry: [], concept: [], style: [] }),
    getAdjustment = () => "qfq",
    openStock = () => {},
    onSendComparison = () => {},
    onAddBasket = () => {},
    escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  }) {
    const esc = escapeHTML;
    const fmtNum = v => Number.isFinite(v) ? Math.round(v).toLocaleString("zh-CN") : "—";
    const fmtFloat = (v, digits = 2) => Number.isFinite(v) ? Number(v).toFixed(digits) : "—";
    const fmtRate = v => Number.isFinite(v) ? Number(v).toFixed(2) + "%" : "—";
    const fmtPct = v => Number.isFinite(v) ? (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%" : "—";
    const fmtDelta = v => Number.isFinite(v) ? (v > 0 ? "+" : "") + v.toLocaleString("zh-CN") : "—";
    const signCls = v => Number.isFinite(v) ? (v > 0 ? "up" : v < 0 ? "down" : "flat") : "flat";

    const state = defaultState(getAdjustment?.());
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (validSavedState(saved)) {
        Object.assign(state, saved);
        state.maPeriods = [...new Set(state.maPeriods)].sort((a, b) => a - b);
      }
    } catch { }

    const save = () => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { }
    };

    let active = false;
    let started = false;
    let running = false;
    let version = 0;
    let queryGen = 0;
    let stocksGen = 0;
    let jobId = null;
    let jobIsFullUniverse = false;
    let jobFormulaKey = "";
    let result = null;
    let stocksResult = null;
    let selectedDate = null;
    let hoverIndex = null;
    let plotted = [];
    let compareGroupIds = [];
    let groupSearchText = "";
    let breakdownSearchText = "";
    let stockSearchText = "";
    let stockPage = 1;
    let stockScopeOverride = null; // { scopeType, groupId, label } when clicking a group count in breakdown
    let pollTimer = null;
    let jobController = null;
    let queryController = null;
    let stocksController = null;
    let exportController = null;
    let breakdownSearchTimer = null;
    let stockSearchTimer = null;

    root.innerHTML = `
      <section class="panel mbs-controls" aria-label="多头均线与回踩统计条件">
        <div class="section-heading">
          <div>
            <h2>多头均线与回踩数量统计</h2>
            <p class="section-note">统计任意均线多头排列及回踩组合的历史时间轴数量与占比，支持全市场、板块、行业、概念一键切换与同轴对比。</p>
          </div>
          <div class="mbs-header-actions">
            <button type="button" class="btn primary" data-mbs-run>开始统计</button>
            <button type="button" class="btn" data-mbs-refresh title="强制刷新重算（Alt+R）" aria-keyshortcuts="Alt+R">刷新重算 <kbd>Alt+R</kbd></button>
            <button type="button" class="btn" data-mbs-cancel disabled>取消</button>
          </div>
        </div>

        <div class="mbs-scope-bar">
          <span class="mbs-field-label">统计范围</span>
          <div class="mbs-scope-pills" role="group" aria-label="多头均线统计范围">
            ${Object.entries(SCOPE_LABELS).map(([key, label]) =>
              `<button type="button" class="btn" data-mbs-scope-btn="${key}" aria-pressed="${state.scopeType === key}">${label}</button>`
            ).join("")}
          </div>
          <div class="mbs-group-picker" data-mbs-group-picker hidden>
            <input type="search" data-mbs-group-search placeholder="搜索板块 / 行业 / 概念（支持拼音）" aria-label="搜索分类名称">
            <select data-mbs-group-select aria-label="选择具体分类"></select>
          </div>
          <span class="section-note" data-mbs-scope-hint></span>
        </div>

        <div class="mbs-basic-grid">
          <label>K线周期
            <select data-mbs-period aria-label="统计周期">
              <option value="day">日线</option>
              <option value="week">周线</option>
              <option value="month">月线</option>
            </select>
          </label>
          <label>复权口径
            <select data-mbs-adjust aria-label="复权方式">
              <option value="qfq">前复权</option>
              <option value="hfq">后复权</option>
              <option value="none">不复权</option>
            </select>
          </label>
          <label>时间轴窗口
            <select data-mbs-days aria-label="时间轴长度">
              <option value="60">近 60 根</option>
              <option value="120">近 120 根</option>
              <option value="240">近 240 根</option>
              <option value="480">近 480 根</option>
              <option value="custom">自定义日期</option>
            </select>
          </label>
          <label>开始日期
            <input type="date" data-mbs-start aria-label="时间轴开始日期" disabled>
          </label>
          <label>结束日期
            <input type="date" data-mbs-end aria-label="时间轴结束日期" disabled>
          </label>
          <div class="mbs-filter-checks">
            <label><input type="checkbox" data-mbs-exclude-st> 排除 ST / 退市</label>
            <label><input type="checkbox" data-mbs-exclude-bj> 排除北交所</label>
          </div>
        </div>

        <div class="mbs-builders-grid">
          <fieldset class="mbs-builder-card">
            <legend>多头均线组合（任意周期）</legend>
            <div class="mbs-preset-row" role="group" aria-label="常用均线组合预设">
              <span class="mbs-mini-label">快捷组合</span>
              ${MA_PRESETS.map(p => `<button type="button" class="btn mbs-preset-btn" data-mbs-ma-preset="${p.periods.join(",")}">${p.label}</button>`).join("")}
            </div>
            <div class="mbs-ma-editor">
              <div class="mbs-ma-chips" data-mbs-ma-chips aria-label="当前已选均线周期"></div>
              <div class="mbs-ma-add-row">
                <select data-mbs-ma-type aria-label="均线类型">
                  <option value="sma">MA (简单均线)</option>
                  <option value="ema">EMA (指数均线)</option>
                </select>
                <input type="text" data-mbs-ma-input placeholder="输入周期，如 8 或 3,8,21,55" aria-label="添加自定义均线周期">
                <button type="button" class="btn" data-mbs-ma-add>添加均线</button>
              </div>
            </div>
            <div class="mbs-ma-constraints">
              <label>收盘价约束
                <select data-mbs-close-rule aria-label="收盘价与均线关系">
                  <option value="none">不限（纯均线多头排列）</option>
                  <option value="shortest">收盘价 ≥ 最短均线</option>
                  <option value="longest">收盘价 ≥ 最长均线</option>
                </select>
              </label>
              <label>均线方向
                <select data-mbs-slope-mode aria-label="均线向上要求">
                  <option value="none">不限</option>
                  <option value="longest">最长均线向上</option>
                  <option value="all">全部所选均线向上</option>
                </select>
              </label>
              <label data-mbs-slope-days-wrap>向上跨度（根）
                <input type="number" data-mbs-slope-days min="1" max="60" step="1" aria-label="均线向上跨度">
              </label>
            </div>
          </fieldset>

          <fieldset class="mbs-builder-card">
            <legend>回踩组合（支持价格回踩 & 均线回踩自由组合）</legend>
            <div class="mbs-preset-row" role="group" aria-label="常用回踩组合预设">
              <span class="mbs-mini-label">快捷组合</span>
              ${PB_PRESETS.map(p => `<button type="button" class="btn mbs-preset-btn" data-mbs-pb-preset="${p.id}">${p.label}</button>`).join("")}
            </div>
            <div class="mbs-pb-list" data-mbs-pb-list></div>
            <div class="mbs-pb-toolbar">
              <button type="button" class="btn" data-mbs-pb-add="price_to_ma">+ 添加价格回踩均线</button>
              <button type="button" class="btn" data-mbs-pb-add="ma_to_ma">+ 添加均线回踩均线</button>
              <label>多条件组合
                <select data-mbs-pb-logic aria-label="回踩组合逻辑">
                  <option value="any">满足任一 (OR)</option>
                  <option value="all">全部同时满足 (AND)</option>
                </select>
              </label>
              <label class="mbs-inline-check"><input type="checkbox" data-mbs-pb-req-bull> 回踩须同时满足多头均线</label>
            </div>
          </fieldset>
        </div>

        <p class="mbs-error" data-mbs-error role="alert" hidden></p>
      </section>

      <div class="stats-progress mbs-progress" data-mbs-progress hidden>
        <progress max="1" value="0" aria-label="多头均线统计进度"></progress>
        <p data-mbs-progress-text></p>
      </div>
      <p class="stats-status" data-mbs-status role="status" aria-live="polite">进入多头均线统计后开始计算时间轴。</p>

      <div class="mbs-results" data-mbs-results hidden>
        <div class="mbs-kpi-grid" data-mbs-kpis aria-label="多头均线核心统计"></div>

        <section class="panel mbs-timeline-panel" aria-label="多头均线与回踩时间轴">
          <div class="section-heading">
            <div>
              <h3>多头均线与回踩时间轴 <span class="badge" data-mbs-scope-badge>全部</span></h3>
              <p class="section-note" data-mbs-timeline-note>悬停查看任意日期读数，点击定位并刷新下方板块/概念排行及个股明细；方向键逐日切换。</p>
            </div>
            <div class="mbs-timeline-actions">
              <button type="button" class="btn" data-mbs-reset-scope hidden>返回全部</button>
              <div class="mbs-mode-toggle" role="group" aria-label="纵轴口径">
                <button type="button" class="btn" data-mbs-display-mode="count" aria-pressed="true">数量 (只)</button>
                <button type="button" class="btn" data-mbs-display-mode="rate" aria-pressed="false">占比 (%)</button>
              </div>
              <button type="button" class="btn" data-mbs-export="timeline" disabled>导出时间轴 CSV</button>
            </div>
          </div>

          <div class="mbs-timeline-controls">
            <div class="mbs-legend" data-mbs-legend></div>
            <div class="mbs-date-nav">
              <button type="button" class="btn" data-mbs-date-step="-1" title="上一交易周期">◀</button>
              <input type="date" data-mbs-selected-date aria-label="选中时间轴日期">
              <button type="button" class="btn" data-mbs-date-step="1" title="下一交易周期">▶</button>
            </div>
          </div>

          <div class="mbs-compare-bar" data-mbs-compare-bar hidden></div>
          <div class="mbs-chart-wrap">
            <svg class="mbs-chart-svg" data-mbs-chart viewBox="0 0 960 280" role="img" tabindex="0" aria-label="多头均线与回踩数量历史时间轴"></svg>
          </div>
          <p class="section-note mbs-readout" data-mbs-readout aria-live="polite"></p>
        </section>

        <section class="panel mbs-breakdown-panel" data-mbs-breakdown-panel hidden aria-label="板块行业概念分布排行">
          <div class="section-heading">
            <div>
              <h3 data-mbs-breakdown-title>板块 / 行业 / 概念多头分布</h3>
              <p class="section-note" data-mbs-breakdown-note>点击「看时间轴」聚焦该板块或概念的历史曲线；勾选「对比」最多叠加 5 条分组曲线同轴比较。</p>
            </div>
            <div class="mbs-breakdown-actions">
              <div class="mbs-cat-tabs" role="tablist" aria-label="分组分布维度">
                <button type="button" class="btn" role="tab" data-mbs-breakdown-cat="board" aria-selected="true">板块</button>
                <button type="button" class="btn" role="tab" data-mbs-breakdown-cat="industry" aria-selected="false">行业</button>
                <button type="button" class="btn" role="tab" data-mbs-breakdown-cat="concept" aria-selected="false">概念</button>
                <button type="button" class="btn" role="tab" data-mbs-breakdown-cat="style" aria-selected="false">风格</button>
              </div>
              <input type="search" class="mbs-search" data-mbs-breakdown-search placeholder="搜索名称 / 拼音" aria-label="搜索板块或概念">
              <button type="button" class="btn" data-mbs-export="breakdown" disabled>导出排行 CSV</button>
            </div>
          </div>
          <p class="section-note" data-mbs-breakdown-warning hidden></p>
          <div class="table-scroll mbs-breakdown-scroll" tabindex="0">
            <table class="market-table mbs-breakdown-table">
              <thead>
                <tr>
                  <th>对比</th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="name">名称 / 分类</button></th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="eligible">有效 / 成份</button></th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="bullCount">多头数量</button></th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="bullRate">多头占比</button></th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="bullDelta">较前日</button></th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="bullPullbackCount">回踩数量</button></th>
                  <th><button type="button" class="text-button mbs-sort-btn" data-mbs-bsort="bullPullbackRate">回踩占比</button></th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody data-mbs-breakdown-body></tbody>
            </table>
          </div>
        </section>

        <section class="panel mbs-stocks-panel" data-mbs-stocks-panel aria-label="当日命中个股明细">
          <div class="section-heading">
            <div>
              <h3 data-mbs-stocks-title>命中个股明细</h3>
              <p class="section-note" data-mbs-stocks-subtitle>点击股票名称跳转到个股精研对应周期与日期。</p>
            </div>
            <div class="mbs-stocks-actions">
              <button type="button" class="btn" data-mbs-stocks-reset-scope hidden>回到当前范围</button>
              <button type="button" class="btn" data-mbs-send-comparison disabled>送入同图对比</button>
              <button type="button" class="btn" data-mbs-add-basket disabled>加入标的篮子</button>
              <button type="button" class="btn" data-mbs-export="stocks" disabled>导出明细 CSV</button>
            </div>
          </div>
          <div class="mbs-stocks-toolbar">
            <div class="mbs-bucket-pills" role="group" aria-label="个股明细类别">
              <button type="button" class="btn" data-mbs-bucket="bull" aria-pressed="true">多头均线 <span class="badge" data-mbs-bcount="bull">0</span></button>
              <button type="button" class="btn" data-mbs-bucket="bull_pullback" aria-pressed="false">多头+回踩 <span class="badge" data-mbs-bcount="bull_pullback">0</span></button>
              <button type="button" class="btn" data-mbs-bucket="pullback" aria-pressed="false">全部回踩 <span class="badge" data-mbs-bcount="pullback">0</span></button>
              <button type="button" class="btn" data-mbs-bucket="unavailable" aria-pressed="false">不可计算 <span class="badge" data-mbs-bcount="unavailable">0</span></button>
            </div>
            <div class="mbs-stocks-filters">
              <input type="search" class="mbs-search" data-mbs-stock-search placeholder="搜索代码 / 名称 / 拼音" aria-label="搜索命中个股">
              <select data-mbs-stock-sort aria-label="个股排序字段">
                <option value="changePct">按涨跌幅</option>
                <option value="bullSpread">按多头发散%</option>
                <option value="pullbackGap">按回踩偏离%</option>
                <option value="close">按收盘价</option>
                <option value="key">按股票代码</option>
              </select>
              <button type="button" class="btn" data-mbs-stock-order>降序 ↓</button>
            </div>
          </div>
          <div class="table-scroll" tabindex="0">
            <table class="market-table mbs-stocks-table">
              <thead><tr data-mbs-stocks-head></tr></thead>
              <tbody data-mbs-stocks-body><tr><td colspan="7" class="stats-empty">统计完成后显示命中个股。</td></tr></tbody>
            </table>
          </div>
          <div class="stats-pagination">
            <button type="button" class="btn" data-mbs-prev disabled>上一页</button>
            <span data-mbs-page>1 / 1</span>
            <button type="button" class="btn" data-mbs-next disabled>下一页</button>
          </div>
        </section>
      </div>
    `;

    const $ = sel => root.querySelector(sel);
    const el = name => $(`[data-mbs-${name}]`);

    function showError(msg = "") {
      const node = el("error");
      node.textContent = msg;
      node.hidden = !msg;
    }

    function setStatus(msg) {
      el("status").textContent = msg;
    }

    function maPrefix() {
      return state.maType === "ema" ? "EMA" : "MA";
    }

    function formulaKeyForState() {
      return JSON.stringify({
        period: state.period,
        adjust: state.adjust,
        maType: state.maType,
        maPeriods: state.maPeriods,
        requireCloseAbove: state.requireCloseAbove,
        slopeMode: state.slopeMode,
        slopeDays: state.slopeDays,
        pullbacks: state.pullbacks,
        pullbackLogic: state.pullbackLogic,
        pullbackRequireBull: state.pullbackRequireBull,
        days: state.startDate || state.endDate ? null : state.days,
        startDate: state.startDate || null,
        endDate: state.endDate || null,
        excludeSt: state.excludeSt,
        excludeBj: state.excludeBj
      });
    }

    function matchingGroupList(category, queryText) {
      const all = getGroups?.()?.[category] || [];
      const q = (queryText || "").trim().toLowerCase();
      if (!q) return all;
      const searchUtils = window.KlineSearchUtils;
      return all.filter(group => {
        if (searchUtils?.matchesStock) {
          return searchUtils.matchesStock({
            key: group.id,
            code: group.section || "",
            name: group.name,
            searchKeys: group.searchKeys || [],
            searchPinyin: group.searchPinyin
          }, q);
        }
        return group.name.toLowerCase().includes(q)
          || (group.section || "").toLowerCase().includes(q)
          || (group.searchKeys || []).some(k => String(k).toLowerCase().includes(q));
      });
    }

    function renderGroupPicker() {
      const picker = el("group-picker");
      const isCat = GROUP_CATEGORIES.includes(state.scopeType);
      picker.hidden = !isCat;
      if (!isCat) {
        if (state.scopeType === "list") {
          const sc = getScope?.() || {};
          const count = Array.isArray(sc.codes) ? sc.codes.length : 0;
          el("scope-hint").textContent = `${sc.label || "当前列表"} · ${fmtNum(count)} 只`;
        } else {
          el("scope-hint").textContent = "全市场扫描后，可即时切换任意板块、行业、概念时间轴并查看全部分布排行。";
        }
        return;
      }
      const list = matchingGroupList(state.scopeType, groupSearchText);
      const select = el("group-select");
      const catLabel = SCOPE_LABELS[state.scopeType];
      const bySection = new Map();
      for (const item of list) {
        const sec = item.section || catLabel;
        if (!bySection.has(sec)) bySection.set(sec, []);
        bySection.get(sec).push(item);
      }
      let html = `<option value="">全部${esc(catLabel)}（全市场扫描，查看所有${esc(catLabel)}排行）</option>`;
      for (const [sec, items] of bySection.entries()) {
        html += `<optgroup label="${esc(sec)}">` + items.map(item => {
          const cnt = item.members?.size ?? item.count ?? item.codes?.length ?? 0;
          return `<option value="${esc(item.id)}">${esc(item.name)} (${cnt})</option>`;
        }).join("") + "</optgroup>";
      }
      select.innerHTML = html;
      const exists = (getGroups?.()?.[state.scopeType] || []).some(g => g.id === state.groupId);
      if (state.groupId && !exists) state.groupId = "";
      if (state.groupId && !list.some(g => g.id === state.groupId)) {
        const chosen = (getGroups?.()?.[state.scopeType] || []).find(g => g.id === state.groupId);
        if (chosen) {
          const opt = document.createElement("option");
          opt.value = chosen.id;
          opt.textContent = `${chosen.name} (${chosen.members?.size ?? chosen.count ?? 0})`;
          select.appendChild(opt);
        }
      }
      select.value = state.groupId || "";
      const totalGroups = (getGroups?.()?.[state.scopeType] || []).length;
      el("scope-hint").textContent = totalGroups
        ? `共 ${fmtNum(totalGroups)} 个${catLabel}分类${state.groupId ? "" : " · 可直接选择具体分类或看全部分布"}`
        : `暂无本地${catLabel}分类数据。`;
    }

    function renderMaChips() {
      const prefix = maPrefix();
      const sorted = [...new Set(state.maPeriods)].sort((a, b) => a - b);
      state.maPeriods = sorted;
      el("ma-chips").innerHTML = sorted.map(n =>
        `<span class="mbs-ma-chip"><b>${prefix}${n}</b><button type="button" data-mbs-ma-remove="${n}" aria-label="移除 ${prefix}${n}" ${sorted.length <= 1 ? "disabled" : ""}>×</button></span>`
      ).join("");
      const currentKey = sorted.join(",");
      for (const btn of root.querySelectorAll("[data-mbs-ma-preset]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.mbsMaPreset === currentKey));
      }
    }

    function renderPullbackRules() {
      const container = el("pb-list");
      const prefix = maPrefix();
      if (!state.pullbacks.length) {
        container.innerHTML = '<p class="section-note mbs-pb-empty">当前未启用回踩组合（仅统计多头均线数量）。可点击上方快捷组合或下方按钮添加任意价格/均线回踩条件。</p>';
      } else {
        container.innerHTML = state.pullbacks.map((rule, idx) => {
          const isMa = rule.kind === "ma_to_ma";
          return `<div class="mbs-pb-row" data-mbs-pb-index="${idx}">
            <select data-mbs-pb-field="kind" aria-label="第${idx + 1}条回踩类型">
              <option value="price_to_ma" ${!isMa ? "selected" : ""}>价格回踩均线</option>
              <option value="ma_to_ma" ${isMa ? "selected" : ""}>均线回踩均线</option>
            </select>
            ${isMa ? `
              <label class="mbs-pb-inline"><span>${prefix}</span><input type="number" data-mbs-pb-field="fast" min="1" max="499" step="1" value="${rule.fast}" aria-label="快线周期"></label>
              <span class="mbs-pb-arrow">踩</span>
              <label class="mbs-pb-inline"><span>${prefix}</span><input type="number" data-mbs-pb-field="target" min="2" max="500" step="1" value="${rule.target}" aria-label="目标均线周期"></label>
            ` : `
              <select data-mbs-pb-field="priceBasis" aria-label="价格回踩判断方式">
                <option value="low_hold" ${rule.priceBasis === "low_hold" ? "selected" : ""}>低点回踩且收盘站上</option>
                <option value="low" ${rule.priceBasis === "low" ? "selected" : ""}>最低价触及</option>
                <option value="close" ${rule.priceBasis === "close" ? "selected" : ""}>收盘价贴近</option>
              </select>
              <label class="mbs-pb-inline"><span>${prefix}</span><input type="number" data-mbs-pb-field="target" min="1" max="500" step="1" value="${rule.target}" aria-label="目标均线周期"></label>
            `}
            <label class="mbs-pb-inline"><span>上沿%</span><input type="number" data-mbs-pb-field="nearPct" min="0" max="20" step="0.1" value="${rule.nearPct}" aria-label="上方贴近容差百分比"></label>
            <label class="mbs-pb-inline"><span>跌破%</span><input type="number" data-mbs-pb-field="belowPct" min="0" max="20" step="0.1" value="${rule.belowPct}" aria-label="允许跌破下沿百分比"></label>
            <label class="mbs-inline-check"><input type="checkbox" data-mbs-pb-field="fromAbove" ${rule.fromAbove ? "checked" : ""}>从上方</label>
            <button type="button" class="text-button mbs-pb-del" data-mbs-pb-remove="${idx}" aria-label="删除第${idx + 1}条回踩条件">删除</button>
          </div>`;
        }).join("");
      }
      const maxReached = state.pullbacks.length >= 8;
      for (const btn of root.querySelectorAll("[data-mbs-pb-add]")) btn.disabled = maxReached;
      el("pb-logic").value = state.pullbackLogic;
      el("pb-logic").disabled = state.pullbacks.length < 2;
      el("pb-req-bull").checked = state.pullbackRequireBull;
      el("pb-req-bull").disabled = !state.pullbacks.length;
    }

    function syncControls() {
      for (const btn of root.querySelectorAll("[data-mbs-scope-btn]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.mbsScopeBtn === state.scopeType));
      }
      renderGroupPicker();
      el("period").value = state.period;
      el("adjust").value = state.adjust;
      const customDates = Boolean(state.startDate || state.endDate);
      el("days").value = customDates ? "custom" : String([60, 120, 240, 480].includes(state.days) ? state.days : 120);
      el("start").disabled = !customDates;
      el("end").disabled = !customDates;
      el("start").value = state.startDate;
      el("end").value = state.endDate;
      el("exclude-st").checked = state.excludeSt;
      el("exclude-bj").checked = state.excludeBj;
      el("ma-type").value = state.maType;
      el("close-rule").value = state.requireCloseAbove;
      el("slope-mode").value = state.slopeMode;
      el("slope-days").value = String(state.slopeDays);
      el("slope-days-wrap").hidden = state.slopeMode === "none";
      renderMaChips();
      renderPullbackRules();
      for (const btn of root.querySelectorAll("[data-mbs-display-mode]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.mbsDisplayMode === state.displayMode));
      }
      for (const btn of root.querySelectorAll("[data-mbs-breakdown-cat]")) {
        btn.setAttribute("aria-selected", String(btn.dataset.mbsBreakdownCat === state.breakdownCategory));
      }
      for (const btn of root.querySelectorAll("[data-mbs-bucket]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.mbsBucket === state.stockBucket));
      }
      el("stock-sort").value = state.stockSort;
      el("stock-order").textContent = state.stockOrder === "desc" ? "降序 ↓" : "升序 ↑";
      syncActionButtons();
    }

    function syncActionButtons() {
      el("run").disabled = running;
      el("refresh").disabled = running;
      el("cancel").disabled = !running;
      const ready = Boolean(result && jobId && !running);
      for (const btn of root.querySelectorAll("[data-mbs-export]")) {
        if (btn.dataset.mbsExport === "breakdown") {
          btn.disabled = !ready || !result?.meta?.isFullUniverse;
        } else {
          btn.disabled = !ready;
        }
      }
    }

    function buildStartPayload(refresh = false) {
      if (!state.maPeriods.length) throw new Error("请至少配置一条均线周期。");
      for (let i = 0; i < state.pullbacks.length; i++) {
        const r = state.pullbacks[i];
        if (!Number.isInteger(r.target) || r.target < 1 || r.target > 500) {
          throw new Error(`第 ${i + 1} 条回踩目标均线须为 1—500 的整数。`);
        }
        if (r.kind === "ma_to_ma") {
          if (!Number.isInteger(r.fast) || r.fast < 1 || r.fast >= r.target) {
            throw new Error(`第 ${i + 1} 条均线回踩须满足快线周期＜目标均线周期。`);
          }
        }
        if (!Number.isFinite(r.nearPct) || r.nearPct < 0 || r.nearPct > 20) {
          throw new Error(`第 ${i + 1} 条上方贴近容差须为 0—20%。`);
        }
        if (!Number.isFinite(r.belowPct) || r.belowPct < 0 || r.belowPct > 20) {
          throw new Error(`第 ${i + 1} 条允许跌破容差须为 0—20%。`);
        }
      }
      const isCustom = el("days").value === "custom";
      const payload = {
        period: state.period,
        adjust: state.adjust,
        maType: state.maType,
        maPeriods: [...state.maPeriods],
        requireCloseAbove: state.requireCloseAbove,
        slopeMode: state.slopeMode,
        slopeDays: state.slopeDays,
        pullbacks: state.pullbacks.map(r => ({ ...r })),
        pullbackLogic: state.pullbackLogic,
        pullbackRequireBull: state.pullbackRequireBull,
        excludeSt: state.excludeSt,
        excludeBj: state.excludeBj,
        scopeType: state.scopeType,
        groupId: GROUP_CATEGORIES.includes(state.scopeType) ? (state.groupId || null) : null,
        refresh
      };
      if (isCustom) {
        if (!state.startDate && !state.endDate) throw new Error("自定义日期模式下请至少填写开始或结束日期。");
        if (state.startDate && state.endDate && state.startDate > state.endDate) throw new Error("开始日期不能晚于结束日期。");
        payload.startDate = state.startDate || null;
        payload.endDate = state.endDate || null;
      } else {
        payload.days = state.days;
      }
      if (state.scopeType === "list") {
        const sc = getScope?.() || {};
        const codes = Array.isArray(sc.codes) ? sc.codes.filter(k => /^\d{6}$/.test(k)) : [];
        if (!codes.length) throw new Error("当前列表范围没有可统计的股票。");
        payload.codes = codes;
      }
      return payload;
    }

    function buildQueryPayload() {
      const body = {
        version: jobId,
        scopeType: state.scopeType,
        groupId: GROUP_CATEGORIES.includes(state.scopeType) ? (state.groupId || null) : null,
        date: selectedDate || null,
        compareGroupIds: jobIsFullUniverse ? compareGroupIds.slice(0, 5) : [],
        breakdownCategory: state.breakdownCategory,
        breakdownSearch: breakdownSearchText.trim(),
        breakdownSort: state.breakdownSort,
        breakdownOrder: state.breakdownOrder
      };
      if (state.scopeType === "list") {
        const sc = getScope?.() || {};
        body.codes = Array.isArray(sc.codes) ? sc.codes.filter(k => /^\d{6}$/.test(k)) : [];
      }
      return body;
    }

    function buildStocksPayload(requestedPage = stockPage) {
      const targetScope = stockScopeOverride || {
        scopeType: state.scopeType,
        groupId: GROUP_CATEGORIES.includes(state.scopeType) ? (state.groupId || null) : null
      };
      const body = {
        version: jobId,
        date: selectedDate,
        scopeType: targetScope.scopeType,
        groupId: targetScope.groupId || null,
        bucket: state.stockBucket,
        search: stockSearchText.trim(),
        sort: state.stockSort,
        order: state.stockOrder,
        page: requestedPage,
        pageSize: 60
      };
      if (targetScope.scopeType === "list") {
        const sc = getScope?.() || {};
        body.codes = Array.isArray(sc.codes) ? sc.codes.filter(k => /^\d{6}$/.test(k)) : [];
      }
      return body;
    }

    function clearRequests() {
      clearTimeout(pollTimer);
      pollTimer = null;
      jobController?.abort();
      jobController = null;
      queryController?.abort();
      queryController = null;
      stocksController?.abort();
      stocksController = null;
      exportController?.abort();
      exportController = null;
    }

    function cancelBackendJob(id) {
      if (id) {
        request(`/api/ma-bull-stats/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }).catch(() => {});
      }
    }

    function cancelScan(message = "统计已取消。") {
      const prevId = jobId;
      const wasRunning = running;
      version++;
      queryGen++;
      stocksGen++;
      clearRequests();
      running = false;
      el("progress").hidden = true;
      syncActionButtons();
      if (wasRunning) {
        cancelBackendJob(prevId);
        setStatus(message);
      }
    }

    async function startScan(refresh = false) {
      showError("");
      let payload;
      try {
        payload = buildStartPayload(refresh);
      } catch (err) {
        showError(err.message);
        return;
      }
      save();
      cancelScan();
      started = true;
      running = true;
      selectedDate = null;
      hoverIndex = null;
      const gen = ++version;
      const nextFormulaKey = formulaKeyForState();
      jobController = new AbortController();
      el("progress").hidden = false;
      el("progress").querySelector("progress").value = 0;
      el("progress-text").textContent = "正在启动多头均线与回踩扫描…";
      setStatus("正在读取本地已收盘行情与缓存复权因子，计算多头均线数量时间轴…");
      syncActionButtons();

      try {
        const created = await request("/api/ma-bull-stats/jobs", {
          method: "POST",
          body: payload,
          signal: jobController.signal
        });
        if (gen !== version || jobController.signal.aborted) {
          cancelBackendJob(created?.id);
          return;
        }
        jobId = created.id;
        jobFormulaKey = nextFormulaKey;
        jobIsFullUniverse = Boolean(created.isFullUniverse);
        if (!jobIsFullUniverse) {
          compareGroupIds = [];
          stockScopeOverride = null;
        }
        await observeJob(jobId, gen);
      } catch (err) {
        if (err?.cancelled || jobController?.signal.aborted || gen !== version) return;
        running = false;
        el("progress").hidden = true;
        syncActionButtons();
        setStatus((err?.message || "启动统计失败。") + " 可点击“刷新重算”重试。");
      }
    }

    async function observeJob(id, gen) {
      if (gen !== version) return;
      try {
        const statusData = await request(`/api/ma-bull-stats/jobs/${encodeURIComponent(id)}`, {
          signal: jobController.signal
        });
        if (gen !== version || jobController?.signal.aborted) return;
        const bar = el("progress").querySelector("progress");
        bar.max = Math.max(1, statusData.total || 1);
        bar.value = statusData.processed || 0;
        el("progress-text").textContent = `${statusData.phase || "正在计算"} · ${fmtNum(statusData.processed || 0)} / ${fmtNum(statusData.total || 0)} 只`;

        if (statusData.status === "failed") {
          running = false;
          el("progress").hidden = true;
          syncActionButtons();
          setStatus((statusData.error || "多头均线统计失败。") + " 可点击“刷新重算”重试。");
          return;
        }
        if (statusData.status === "cancelled") {
          running = false;
          el("progress").hidden = true;
          syncActionButtons();
          setStatus("统计已取消。");
          return;
        }
        if (statusData.status === "complete") {
          running = false;
          el("progress").hidden = true;
          jobIsFullUniverse = Boolean(statusData.isFullUniverse);
          syncActionButtons();
          await runQuery();
          return;
        }
        pollTimer = setTimeout(() => { void observeJob(id, gen); }, 350);
      } catch (err) {
        if (err?.cancelled || jobController?.signal.aborted || gen !== version) return;
        running = false;
        el("progress").hidden = true;
        syncActionButtons();
        setStatus((err?.message || "查询统计进度失败。") + " 可点击“刷新重算”重试。");
      }
    }

    async function runQuery({ keepStocks = false } = {}) {
      if (!jobId || running) return;
      queryController?.abort();
      const abort = new AbortController();
      queryController = abort;
      const gen = version;
      const qGen = ++queryGen;
      try {
        const data = await request("/api/ma-bull-stats/query", {
          method: "POST",
          body: buildQueryPayload(),
          signal: abort.signal
        });
        if (gen !== version || qGen !== queryGen || abort.signal.aborted) return;
        result = data;
        selectedDate = data.date;
        el("results").hidden = false;
        renderResults();
        syncActionButtons();
        const p = data.meta.params;
        const combo = `${data.meta.maTypeLabel}(${p.maPeriods.join("/")})`;
        const pbText = data.meta.pullbackEnabled
          ? ` · 回踩组合(${p.pullbacks.length}条/${p.pullbackLogic === "all" ? "全满足" : "任一"})`
          : "";
        setStatus(`${data.meta.periodLabel} · ${data.meta.adjustLabel} · ${combo}${pbText} · ${data.scopeLabel} · ${data.meta.startDate} 至 ${data.meta.endDate}（共 ${fmtNum(data.meta.tradingPeriods)} 个周期，扫描 ${fmtNum(data.meta.scanned)} 只，排除 ${fmtNum(data.meta.excluded)} 只）`);
        if (!keepStocks) {
          stockPage = 1;
          await loadStocks(1);
        }
      } catch (err) {
        if (abort.signal.aborted || err?.cancelled || gen !== version || qGen !== queryGen) return;
        if (err?.status === 409) {
          await startScan(false);
          return;
        }
        setStatus(err?.message || "查询多头均线统计失败。");
      } finally {
        if (queryController === abort) queryController = null;
      }
    }

    async function loadStocks(requestedPage = stockPage) {
      if (!result || !jobId || !selectedDate) return;
      stocksController?.abort();
      const abort = new AbortController();
      stocksController = abort;
      const gen = version;
      const sGen = ++stocksGen;
      el("stocks-body").innerHTML = '<tr><td colspan="8" class="stats-empty">正在读取命中个股明细…</td></tr>';
      try {
        const data = await request("/api/ma-bull-stats/stocks", {
          method: "POST",
          body: buildStocksPayload(requestedPage),
          signal: abort.signal
        });
        if (gen !== version || sGen !== stocksGen || abort.signal.aborted) return;
        stocksResult = data;
        stockPage = data.page;
        renderStocks();
      } catch (err) {
        if (abort.signal.aborted || err?.cancelled || gen !== version || sGen !== stocksGen) return;
        el("stocks-body").innerHTML = `<tr><td colspan="8" class="stats-empty">${esc(err?.message || "加载个股明细失败。")}</td></tr>`;
      } finally {
        if (stocksController === abort) stocksController = null;
      }
    }

    function renderKpis() {
      if (!result) return;
      const s = result.snapshot;
      const pbEnabled = result.meta.pullbackEnabled;
      const pbReqBull = result.meta.params.pullbackRequireBull;
      const pbTitle = pbReqBull ? "多头 + 回踩数量" : "回踩组合数量";
      const pbDelta = pbReqBull ? s.bullPullbackDelta : s.pullbackDelta;
      const cards = [
        [
          "多头均线数量",
          `${fmtNum(s.bullCount)} 只`,
          signCls(s.bullDelta),
          `占比 ${fmtRate(s.bullRate)} · 较前日 ${fmtDelta(s.bullDelta)}`
        ],
        [
          pbTitle,
          pbEnabled ? `${fmtNum(s.activePullbackCount)} 只` : "未启用",
          pbEnabled ? signCls(pbDelta) : "flat",
          pbEnabled ? `占比 ${fmtRate(s.activePullbackRate)} · 较前日 ${fmtDelta(pbDelta)}` : "可在上方添加价格或均线回踩组合"
        ],
        [
          "时间轴多头均值 / 峰值",
          `${fmtFloat(s.avgBullCount, 1)} / ${fmtNum(s.maxBullCount)}`,
          "flat",
          `峰值日 ${s.maxBullDate} · 低谷 ${fmtNum(s.minBullCount)} (${s.minBullDate})`
        ],
        [
          "有效参与样本",
          `${fmtNum(s.eligible)} / ${fmtNum(s.scopeTotal)}`,
          "flat",
          `不可计算 ${fmtNum(s.unavailable)} 只（停牌/缺因子/历史不足）`
        ]
      ];
      el("kpis").innerHTML = cards.map(([title, value, cls, sub]) =>
        `<div class="stats-kpi-card mbs-kpi-card"><span>${esc(title)}</span><strong class="mono ${cls}">${esc(value)}</strong><small>${esc(sub)}</small></div>`
      ).join("");
    }

    function renderTimelineHeader() {
      if (!result) return;
      el("scope-badge").textContent = result.scopeLabel;
      el("reset-scope").hidden = !(result.meta.isFullUniverse && (state.scopeType !== "all" || Boolean(state.groupId)));
      const trailing = result.trailingUnavailableDates || [];
      el("timeline-note").textContent = trailing.length
        ? `最新交易日 ${trailing.at(-1)} 有效样本为 0（常见为当日复权因子尚未同步），已自动定位至最近有效日 ${result.defaultDate}；可切换不复权或点选任意日期查看。`
        : "悬停查看任意日期读数，点击定位并刷新下方板块/概念排行及个股明细；方向键逐日切换。";
      const dates = result.timeline.map(r => r.date);
      const dateInput = el("selected-date");
      dateInput.min = dates[0] || "";
      dateInput.max = dates.at(-1) || "";
      dateInput.value = selectedDate || "";
      const curIdx = dates.indexOf(selectedDate);
      root.querySelector('[data-mbs-date-step="-1"]').disabled = curIdx <= 0;
      root.querySelector('[data-mbs-date-step="1"]').disabled = curIdx < 0 || curIdx >= dates.length - 1;

      const pbEnabled = result.meta.pullbackEnabled;
      const compareActive = (result.compareSeries || []).length > 0;
      const legendItems = [
        `<label class="mbs-legend-item" style="--series-color:#f16b73"><input type="checkbox" data-mbs-series="bull" ${state.showBull ? "checked" : ""}><i></i>多头均线</label>`
      ];
      if (pbEnabled) {
        legendItems.push(`<label class="mbs-legend-item" style="--series-color:#e5b25d"><input type="checkbox" data-mbs-series="bullPullback" ${state.showBullPullback ? "checked" : ""}><i></i>多头 + 回踩</label>`);
        legendItems.push(`<label class="mbs-legend-item" style="--series-color:#58c4dd"><input type="checkbox" data-mbs-series="pullback" ${state.showPullback ? "checked" : ""}><i></i>全部回踩</label>`);
      }
      el("legend").innerHTML = legendItems.join("");

      const cmpBar = el("compare-bar");
      if (!compareActive) {
        cmpBar.hidden = true;
        cmpBar.innerHTML = "";
      } else {
        cmpBar.hidden = false;
        const metricButtons = pbEnabled ? `
          <span class="mbs-mini-label">叠加口径</span>
          <button type="button" class="btn mbs-mini-btn" data-mbs-cmp-metric="bull" aria-pressed="${state.compareMetric === "bull"}">多头均线</button>
          <button type="button" class="btn mbs-mini-btn" data-mbs-cmp-metric="bullPullback" aria-pressed="${state.compareMetric === "bullPullback"}">多头+回踩</button>
        ` : "";
        const chips = result.compareSeries.map((series, idx) => {
          const color = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
          return `<span class="mbs-cmp-chip" style="--cmp-color:${color}"><i></i>${esc(series.name)}<button type="button" data-mbs-cmp-remove="${esc(series.id)}" aria-label="移除对比 ${esc(series.name)}">×</button></span>`;
        }).join("");
        cmpBar.innerHTML = `${metricButtons}<div class="mbs-cmp-chips">${chips}</div><button type="button" class="text-button" data-mbs-cmp-clear>清空对比</button>`;
      }
    }

    function seriesValue(row, key) {
      if (!row) return null;
      const isRate = state.displayMode === "rate";
      if (key === "bull") return isRate ? row.bullRate : row.bullCount;
      if (key === "bullPullback") return isRate ? row.bullPullbackRate : row.bullPullbackCount;
      if (key === "pullback") return isRate ? row.pullbackRate : row.pullbackCount;
      return null;
    }

    function drawTimeline() {
      const svg = el("chart");
      plotted = result?.timeline || [];
      if (!plotted.length) {
        svg.innerHTML = '<text x="480" y="140" text-anchor="middle" fill="currentColor">所选区间没有已收盘交易数据</text>';
        el("readout").textContent = "";
        return;
      }
      const width = 960, height = 280, left = 58, right = 942, top = 18, bottom = 242;
      const plotW = right - left, plotH = bottom - top;
      const pbEnabled = result.meta.pullbackEnabled;
      const isRate = state.displayMode === "rate";
      const compareSeries = result.compareSeries || [];
      const compareKey = (pbEnabled && state.compareMetric === "bullPullback") ? "bullPullback" : "bull";

      const activeMainKeys = [];
      if (state.showBull) activeMainKeys.push("bull");
      if (pbEnabled && state.showBullPullback) activeMainKeys.push("bullPullback");
      if (pbEnabled && state.showPullback) activeMainKeys.push("pullback");

      let maxVal = isRate ? 10 : 1;
      for (const row of plotted) {
        for (const k of activeMainKeys) {
          const v = seriesValue(row, k);
          if (Number.isFinite(v) && v > maxVal) maxVal = v;
        }
      }
      for (const series of compareSeries) {
        for (const row of series.timeline) {
          const v = seriesValue(row, compareKey);
          if (Number.isFinite(v) && v > maxVal) maxVal = v;
        }
      }
      if (isRate) {
        maxVal = Math.min(100, Math.ceil(maxVal / 10) * 10 || 10);
      } else {
        maxVal = Math.max(1, Math.ceil(maxVal * 1.08));
      }

      const xOf = idx => plotted.length > 1 ? left + idx / (plotted.length - 1) * plotW : (left + right) / 2;
      const yOf = val => bottom - (Math.max(0, Math.min(maxVal, val)) / maxVal) * plotH;

      const ticks = [...new Set([0, 0.25, 0.5, 0.75, 1].map(r => isRate ? Math.round(maxVal * r) : Math.round(maxVal * r)))];
      let markup = `<defs><linearGradient id="mbs-bull-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f16b73" stop-opacity="0.24"/><stop offset="100%" stop-color="#f16b73" stop-opacity="0.01"/></linearGradient></defs>`;
      markup += ticks.map(val => {
        const y = yOf(val).toFixed(1);
        const label = isRate ? `${val}%` : fmtNum(val);
        return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" class="grid-line"/><text x="${left - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" class="axis-text">${label}</text>`;
      }).join("");

      const buildPath = (rows, key) => {
        let d = "", drawing = false;
        for (let i = 0; i < rows.length; i++) {
          const v = seriesValue(rows[i], key);
          if (!Number.isFinite(v)) { drawing = false; continue; }
          d += `${drawing ? "L" : "M"}${xOf(i).toFixed(2)},${yOf(v).toFixed(2)} `;
          drawing = true;
        }
        return d.trim();
      };

      // Draw pullback bars behind lines when no compare overlay or when enabled
      if (pbEnabled && state.showBullPullback && !compareSeries.length) {
        const slotW = plotW / Math.max(1, plotted.length);
        const barW = Math.max(1.5, Math.min(12, slotW * 0.65));
        for (let i = 0; i < plotted.length; i++) {
          const v = seriesValue(plotted[i], "bullPullback");
          if (!Number.isFinite(v) || v <= 0) continue;
          const x = xOf(i) - barW / 2;
          const y = yOf(v);
          const h = Math.max(1.5, bottom - y);
          markup += `<rect class="mbs-pb-bar" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}" rx="1"/>`;
        }
      }

      // Main bullish area + line
      if (state.showBull) {
        const bullPath = buildPath(plotted, "bull");
        if (bullPath) {
          if (!compareSeries.length) {
            const firstValid = plotted.findIndex(r => Number.isFinite(seriesValue(r, "bull")));
            let lastValid = -1;
            for (let i = plotted.length - 1; i >= 0; i--) {
              if (Number.isFinite(seriesValue(plotted[i], "bull"))) { lastValid = i; break; }
            }
            if (firstValid >= 0 && lastValid >= firstValid) {
              markup += `<path d="${bullPath} L${xOf(lastValid).toFixed(2)},${bottom} L${xOf(firstValid).toFixed(2)},${bottom} Z" fill="url(#mbs-bull-fill)"/>`;
            }
          }
          markup += `<path d="${bullPath}" fill="none" stroke="#f16b73" stroke-width="2" vector-effect="non-scaling-stroke" data-mbs-line="bull"/>`;
        }
      }

      // Bull + pullback line when compare overlay is active (cleaner than bars alongside multiple lines)
      if (pbEnabled && state.showBullPullback && compareSeries.length) {
        const d = buildPath(plotted, "bullPullback");
        if (d) markup += `<path d="${d}" fill="none" stroke="#e5b25d" stroke-width="1.8" vector-effect="non-scaling-stroke" data-mbs-line="bullPullback"/>`;
      }

      // Raw pullback dashed line
      if (pbEnabled && state.showPullback) {
        const d = buildPath(plotted, "pullback");
        if (d) markup += `<path d="${d}" fill="none" stroke="#58c4dd" stroke-width="1.5" stroke-dasharray="5,3" vector-effect="non-scaling-stroke" data-mbs-line="pullback"/>`;
      }

      // Compare group curves
      compareSeries.forEach((series, idx) => {
        const color = COMPARE_PALETTE[idx % COMPARE_PALETTE.length];
        const d = buildPath(series.timeline, compareKey);
        if (d) markup += `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.9" vector-effect="non-scaling-stroke" data-mbs-compare-line="${esc(series.id)}"/>`;
      });

      // X-axis date ticks (up to 5 evenly spaced labels)
      const labelIndices = plotted.length <= 5
        ? plotted.map((_, i) => i)
        : [0, 0.25, 0.5, 0.75, 1].map(r => Math.round(r * (plotted.length - 1)));
      for (const idx of [...new Set(labelIndices)]) {
        const anchor = idx === 0 ? "start" : idx === plotted.length - 1 ? "end" : "middle";
        markup += `<text x="${xOf(idx).toFixed(1)}" y="${height - 10}" text-anchor="${anchor}" class="axis-text">${esc(plotted[idx].date)}</text>`;
      }

      // Selected date vertical line + dot
      const selIdx = plotted.findIndex(r => r.date === selectedDate);
      if (selIdx >= 0) {
        const sx = xOf(selIdx).toFixed(2);
        markup += `<line x1="${sx}" x2="${sx}" y1="${top}" y2="${bottom}" class="mbs-selected-line"/>`;
        if (state.showBull) {
          const v = seriesValue(plotted[selIdx], "bull");
          if (Number.isFinite(v)) {
            markup += `<circle cx="${sx}" cy="${yOf(v).toFixed(2)}" r="4" class="mbs-selected-dot"/>`;
          }
        }
      }

      markup += `<line data-mbs-cursor x1="${left}" x2="${left}" y1="${top}" y2="${bottom}" class="mbs-hover-line" hidden/>`;
      svg.innerHTML = markup;
      const showIdx = hoverIndex !== null && plotted[hoverIndex] ? hoverIndex : (selIdx >= 0 ? selIdx : plotted.length - 1);
      showReadout(showIdx, false);
    }

    function showReadout(index, showHoverLine = true) {
      const row = plotted[index];
      if (!row) return;
      hoverIndex = index;
      const parts = [
        `${row.date}`,
        `多头均线 ${fmtNum(row.bullCount)} 只 (${fmtRate(row.bullRate)})`
      ];
      if (result?.meta?.pullbackEnabled) {
        parts.push(`多头+回踩 ${fmtNum(row.bullPullbackCount)} 只 (${fmtRate(row.bullPullbackRate)})`);
        if (state.showPullback) {
          parts.push(`全部回踩 ${fmtNum(row.pullbackCount)} 只 (${fmtRate(row.pullbackRate)})`);
        }
      }
      parts.push(`有效 ${fmtNum(row.eligible)} / ${fmtNum(row.scopeTotal)} 只`);
      const cmp = result?.compareSeries || [];
      if (cmp.length) {
        const key = (result.meta.pullbackEnabled && state.compareMetric === "bullPullback") ? "bullPullback" : "bull";
        for (const s of cmp) {
          const r = s.timeline[index];
          if (r) {
            const cnt = key === "bullPullback" ? r.bullPullbackCount : r.bullCount;
            const rt = key === "bullPullback" ? r.bullPullbackRate : r.bullRate;
            parts.push(`${s.name} ${fmtNum(cnt)} (${fmtRate(rt)})`);
          }
        }
      }
      el("readout").textContent = parts.join(" · ");
      const line = el("chart").querySelector("[data-mbs-cursor]");
      if (line) {
        if (showHoverLine) {
          const x = plotted.length > 1 ? 58 + index / (plotted.length - 1) * (942 - 58) : 500;
          line.removeAttribute("hidden");
          line.setAttribute("x1", x.toFixed(2));
          line.setAttribute("x2", x.toFixed(2));
        } else {
          line.setAttribute("hidden", "");
        }
      }
    }

    function renderBreakdown() {
      const panel = el("breakdown-panel");
      if (!result || !result.meta.isFullUniverse) {
        panel.hidden = true;
        return;
      }
      panel.hidden = false;
      const catLabel = SCOPE_LABELS[state.breakdownCategory];
      el("breakdown-title").textContent = `${selectedDate || ""} · 各${catLabel}多头均线与回踩分布`;
      const warn = result.meta.groupWarnings?.[state.breakdownCategory];
      const warnNode = el("breakdown-warning");
      if (Array.isArray(warn) && warn.length) {
        warnNode.hidden = false;
        warnNode.textContent = `分类读取提示：${warn.join("；")}`;
      } else {
        warnNode.hidden = true;
      }

      for (const btn of root.querySelectorAll("[data-mbs-bsort]")) {
        const activeSort = btn.dataset.mbsBsort === state.breakdownSort;
        btn.classList.toggle("is-sorted", activeSort);
        btn.dataset.sortDir = activeSort ? state.breakdownOrder : "";
      }

      const rows = result.breakdown || [];
      const pbEnabled = result.meta.pullbackEnabled;
      const pbReqBull = result.meta.params.pullbackRequireBull;
      const tbody = el("breakdown-body");
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="9" class="stats-empty">${breakdownSearchText.trim() ? "没有匹配的分类名称。" : `暂无${esc(catLabel)}分类数据。`}</td></tr>`;
        return;
      }
      tbody.innerHTML = rows.map(row => {
        const checked = compareGroupIds.includes(row.id);
        const disableCheck = !checked && compareGroupIds.length >= 5;
        const bullBarW = Number.isFinite(row.bullRate) ? Math.max(0, Math.min(100, row.bullRate)) : 0;
        const pbCount = pbReqBull ? row.bullPullbackCount : row.pullbackCount;
        const pbRate = pbReqBull ? row.bullPullbackRate : row.pullbackRate;
        const pbBarW = Number.isFinite(pbRate) ? Math.max(0, Math.min(100, pbRate)) : 0;
        const focused = state.scopeType === row.category && state.groupId === row.id;
        return `<tr class="${focused ? "is-focused-group" : ""}">
          <td><input type="checkbox" data-mbs-cmp-toggle="${esc(row.id)}" ${checked ? "checked" : ""} ${disableCheck ? "disabled" : ""} aria-label="叠加对比 ${esc(row.name)}"></td>
          <th scope="row" class="mbs-group-name"><span>${esc(row.name)}</span><small>${esc(row.section)}</small></th>
          <td class="mono">${fmtNum(row.eligible)} / ${fmtNum(row.totalMembers)}</td>
          <td class="mono"><button type="button" class="text-button mbs-count-btn" data-mbs-drill-stocks="${esc(row.id)}" data-mbs-drill-cat="${esc(row.category)}" data-mbs-drill-name="${esc(row.name)}" data-mbs-drill-bucket="bull">${fmtNum(row.bullCount)}</button></td>
          <td><span class="mbs-rate-cell"><span class="mbs-rate-track"><span class="mbs-rate-fill is-bull" style="width:${bullBarW.toFixed(1)}%"></span></span><span class="mono">${esc(fmtRate(row.bullRate))}</span></span></td>
          <td class="mono ${signCls(row.bullDelta)}">${esc(fmtDelta(row.bullDelta))}</td>
          <td class="mono">${pbEnabled ? `<button type="button" class="text-button mbs-count-btn" data-mbs-drill-stocks="${esc(row.id)}" data-mbs-drill-cat="${esc(row.category)}" data-mbs-drill-name="${esc(row.name)}" data-mbs-drill-bucket="${pbReqBull ? "bull_pullback" : "pullback"}">${fmtNum(pbCount)}</button>` : "—"}</td>
          <td>${pbEnabled ? `<span class="mbs-rate-cell"><span class="mbs-rate-track"><span class="mbs-rate-fill is-pb" style="width:${pbBarW.toFixed(1)}%"></span></span><span class="mono">${esc(fmtRate(pbRate))}</span></span>` : "—"}</td>
          <td><button type="button" class="btn mbs-mini-btn" data-mbs-focus-group="${esc(row.id)}" data-mbs-focus-cat="${esc(row.category)}">${focused ? "当前时间轴" : "看时间轴"}</button></td>
        </tr>`;
      }).join("");
    }

    function renderStocks() {
      if (!stocksResult) return;
      const data = stocksResult;
      const counts = data.counts || {};
      for (const key of ["bull", "bull_pullback", "pullback", "unavailable"]) {
        const badge = root.querySelector(`[data-mbs-bcount="${key}"]`);
        if (badge) badge.textContent = fmtNum(counts[key] || 0);
      }
      for (const btn of root.querySelectorAll("[data-mbs-bucket]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.mbsBucket === state.stockBucket));
      }
      el("stocks-reset-scope").hidden = !stockScopeOverride;
      const bucketNames = { bull: "多头均线", bull_pullback: "多头+回踩", pullback: "全部回踩", unavailable: "不可计算" };
      el("stocks-title").textContent = `${data.date} · ${data.scopeLabel} · ${bucketNames[data.bucket] || ""}（${fmtNum(data.total)} 只）`;
      const prefix = data.maTypeLabel || maPrefix();
      const maCols = (data.maPeriods || []).slice(0, 6);
      const showUnavail = data.bucket === "unavailable";

      el("stocks-head").innerHTML = (showUnavail
        ? ["股票", "收盘价", "不可计算原因"]
        : ["股票", "收盘价", "涨跌幅", `${prefix}(${maCols.join("/")})`, "多头发散", "回踩偏离 / 命中规则"]
      ).map(h => `<th scope="col">${esc(h)}</th>`).join("");

      const rows = data.rows || [];
      el("stocks-body").innerHTML = rows.length
        ? rows.map(row => {
          if (showUnavail) {
            return `<tr>
              <th scope="row"><button type="button" class="text-button mbs-stock-link" data-mbs-open-stock="${esc(row.key)}">${esc(row.name)} <small class="mono">${esc(row.code)}</small></button></th>
              <td class="mono">${esc(fmtFloat(row.close, 2))}</td>
              <td>${esc(row.reason || "数据不足")}</td>
            </tr>`;
          }
          const maText = maCols.map(p => fmtFloat(row.maValues?.[String(p)], 2)).join(" / ");
          const pbBadges = (row.matchedPullbacks || []).map(lbl => `<span class="mbs-pb-tag">${esc(lbl)}</span>`).join("");
          return `<tr>
            <th scope="row"><button type="button" class="text-button mbs-stock-link" data-mbs-open-stock="${esc(row.key)}">${esc(row.name)} <small class="mono">${esc(row.code)}</small></button></th>
            <td class="mono">${esc(fmtFloat(row.close, 2))}</td>
            <td class="mono ${signCls(row.changePct)}">${esc(fmtPct(row.changePct))}</td>
            <td class="mono">${esc(maText)}</td>
            <td class="mono ${signCls(row.bullSpreadPct)}">${esc(fmtPct(row.bullSpreadPct))}</td>
            <td class="mbs-pb-cell"><span class="mono">${esc(fmtPct(row.pullbackGapPct))}</span> ${pbBadges}</td>
          </tr>`;
        }).join("")
        : `<tr><td colspan="${showUnavail ? 3 : 6}" class="stats-empty">${stockSearchText.trim() ? "当前搜索词无匹配个股。" : "该日期当前类别下没有命中个股。"}</td></tr>`;

      const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
      el("page").textContent = `${data.page} / ${pages} · 共 ${fmtNum(data.total)} 只`;
      el("prev").disabled = data.page <= 1;
      el("next").disabled = data.page >= pages;

      const keys = [...new Set(rows.map(r => r.key))];
      el("send-comparison").disabled = !keys.length;
      el("add-basket").disabled = !keys.length;
    }

    function renderResults() {
      renderKpis();
      renderTimelineHeader();
      drawTimeline();
      renderBreakdown();
    }

    function addMaPeriodsFromInput() {
      const input = el("ma-input");
      const raw = input.value.trim();
      if (!raw) return;
      const tokens = raw.split(/[,，/\s]+/).filter(Boolean);
      const parsed = [];
      for (const tok of tokens) {
        if (!/^\d+$/.test(tok)) { showError("均线周期须为 1—500 的正整数，可用逗号或空格分隔。"); return; }
        const num = Number(tok);
        if (num < 1 || num > 500) { showError("均线周期须在 1—500 之间。"); return; }
        parsed.push(num);
      }
      const next = [...new Set([...state.maPeriods, ...parsed])].sort((a, b) => a - b);
      if (next.length > 12) { showError("均线组合最多支持 12 条均线。"); return; }
      showError("");
      state.maPeriods = next;
      input.value = "";
      save();
      renderMaChips();
    }

    async function handleScopeChange(nextScope, nextGroupId = "") {
      state.scopeType = nextScope;
      state.groupId = GROUP_CATEGORIES.includes(nextScope) ? nextGroupId : "";
      if (GROUP_CATEGORIES.includes(nextScope)) {
        state.breakdownCategory = nextScope;
      }
      stockScopeOverride = null;
      save();
      syncControls();
      // Instant slice if full-universe scan already matches current formula!
      if (jobId && !running && jobIsFullUniverse && jobFormulaKey === formulaKeyForState()) {
        await runQuery();
      } else if (started) {
        await startScan(false);
      }
    }

    async function downloadCsv(kind) {
      if (!result || !jobId) return;
      exportController?.abort();
      exportController = new AbortController();
      const body = kind === "stocks" ? { ...buildStocksPayload(1), kind: "stocks" } : { ...buildQueryPayload(), kind };
      try {
        const blob = await request("/api/ma-bull-stats/export", {
          method: "POST",
          body,
          responseKind: "blob",
          signal: exportController.signal
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `kline30-ma-bull-${kind}-${selectedDate || "all"}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setStatus("已导出 CSV 文件。");
      } catch (err) {
        if (!err?.cancelled) setStatus(err?.message || "导出 CSV 失败。");
      }
    }

    // Event bindings
    el("group-search").addEventListener("input", () => {
      groupSearchText = el("group-search").value;
      renderGroupPicker();
    });
    el("group-select").addEventListener("change", () => {
      void handleScopeChange(state.scopeType, el("group-select").value);
    });
    el("period").addEventListener("change", () => { state.period = el("period").value; save(); });
    el("adjust").addEventListener("change", () => { state.adjust = el("adjust").value; save(); });
    el("days").addEventListener("change", () => {
      const val = el("days").value;
      if (val === "custom") {
        el("start").disabled = false;
        el("end").disabled = false;
      } else {
        state.days = Number(val);
        state.startDate = "";
        state.endDate = "";
        el("start").value = "";
        el("end").value = "";
        el("start").disabled = true;
        el("end").disabled = true;
      }
      save();
    });
    el("start").addEventListener("change", () => { state.startDate = el("start").value; save(); });
    el("end").addEventListener("change", () => { state.endDate = el("end").value; save(); });
    el("exclude-st").addEventListener("change", () => { state.excludeSt = el("exclude-st").checked; save(); });
    el("exclude-bj").addEventListener("change", () => { state.excludeBj = el("exclude-bj").checked; save(); });
    el("ma-type").addEventListener("change", () => { state.maType = el("ma-type").value; save(); renderMaChips(); renderPullbackRules(); });
    el("close-rule").addEventListener("change", () => { state.requireCloseAbove = el("close-rule").value; save(); });
    el("slope-mode").addEventListener("change", () => {
      state.slopeMode = el("slope-mode").value;
      el("slope-days-wrap").hidden = state.slopeMode === "none";
      save();
    });
    el("slope-days").addEventListener("change", () => {
      const n = Number(el("slope-days").value);
      if (Number.isInteger(n) && n >= 1 && n <= 60) { state.slopeDays = n; save(); }
    });
    el("ma-input").addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); addMaPeriodsFromInput(); }
    });
    el("pb-logic").addEventListener("change", () => { state.pullbackLogic = el("pb-logic").value; save(); });
    el("pb-req-bull").addEventListener("change", () => { state.pullbackRequireBull = el("pb-req-bull").checked; save(); });

    el("pb-list").addEventListener("change", event => {
      const field = event.target.dataset?.mbsPbField;
      const rowEl = event.target.closest("[data-mbs-pb-index]");
      if (!field || !rowEl) return;
      const idx = Number(rowEl.dataset.mbsPbIndex);
      const rule = state.pullbacks[idx];
      if (!rule) return;
      if (field === "kind") {
        const nextKind = event.target.value;
        if (nextKind === "ma_to_ma") {
          const target = Math.max(2, rule.target || 10);
          state.pullbacks[idx] = { kind: "ma_to_ma", fast: Math.min(5, target - 1), target, nearPct: 1.0, belowPct: 0.0, fromAbove: true };
        } else {
          state.pullbacks[idx] = { kind: "price_to_ma", target: rule.target || 10, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true };
        }
        save();
        renderPullbackRules();
        return;
      }
      if (field === "priceBasis") rule.priceBasis = event.target.value;
      else if (field === "fromAbove") rule.fromAbove = event.target.checked;
      else if (field === "fast" || field === "target") rule[field] = Math.round(Number(event.target.value));
      else if (field === "nearPct" || field === "belowPct") rule[field] = Number(event.target.value);
      save();
    });

    el("selected-date").addEventListener("change", () => {
      const val = el("selected-date").value;
      if (!val || !result) return;
      selectedDate = val;
      hoverIndex = null;
      void runQuery();
    });

    el("legend").addEventListener("change", event => {
      const key = event.target.dataset?.mbsSeries;
      if (!key) return;
      if (key === "bull") state.showBull = event.target.checked;
      else if (key === "bullPullback") state.showBullPullback = event.target.checked;
      else if (key === "pullback") state.showPullback = event.target.checked;
      save();
      drawTimeline();
    });

    el("breakdown-search").addEventListener("input", () => {
      breakdownSearchText = el("breakdown-search").value;
      clearTimeout(breakdownSearchTimer);
      breakdownSearchTimer = setTimeout(() => { void runQuery({ keepStocks: true }); }, 180);
    });

    el("stock-search").addEventListener("input", () => {
      stockSearchText = el("stock-search").value;
      stockPage = 1;
      clearTimeout(stockSearchTimer);
      stockSearchTimer = setTimeout(() => { void loadStocks(1); }, 180);
    });

    el("stock-sort").addEventListener("change", () => {
      state.stockSort = el("stock-sort").value;
      stockPage = 1;
      save();
      void loadStocks(1);
    });

    root.addEventListener("change", event => {
      const cmpId = event.target.dataset?.mbsCmpToggle;
      if (!cmpId) return;
      if (event.target.checked) {
        if (!compareGroupIds.includes(cmpId) && compareGroupIds.length < 5) compareGroupIds.push(cmpId);
      } else {
        compareGroupIds = compareGroupIds.filter(id => id !== cmpId);
      }
      void runQuery({ keepStocks: true });
    });

    root.addEventListener("click", event => {
      const btn = event.target.closest("button");
      if (!btn) return;
      if (btn === el("run")) { void startScan(false); return; }
      if (btn === el("refresh")) { void startScan(true); return; }
      if (btn === el("cancel")) { cancelScan(); return; }
      if (btn === el("ma-add")) { addMaPeriodsFromInput(); return; }

      if (btn.dataset.mbsScopeBtn) {
        groupSearchText = "";
        el("group-search").value = "";
        void handleScopeChange(btn.dataset.mbsScopeBtn, "");
        return;
      }
      if (btn.dataset.mbsMaPreset) {
        state.maPeriods = btn.dataset.mbsMaPreset.split(",").map(Number);
        showError("");
        save();
        renderMaChips();
        return;
      }
      if (btn.dataset.mbsMaRemove) {
        const val = Number(btn.dataset.mbsMaRemove);
        if (state.maPeriods.length > 1) {
          state.maPeriods = state.maPeriods.filter(n => n !== val);
          save();
          renderMaChips();
        }
        return;
      }
      if (btn.dataset.mbsPbPreset) {
        const preset = PB_PRESETS.find(p => p.id === btn.dataset.mbsPbPreset);
        if (preset) {
          state.pullbacks = preset.rules.map(r => ({ ...r }));
          state.pullbackLogic = preset.logic;
          showError("");
          save();
          renderPullbackRules();
        }
        return;
      }
      if (btn.dataset.mbsPbAdd) {
        if (state.pullbacks.length >= 8) return;
        const kind = btn.dataset.mbsPbAdd;
        const defaultTarget = state.maPeriods[1] || state.maPeriods[0] || 10;
        const defaultFast = state.maPeriods[0] && state.maPeriods[0] < defaultTarget ? state.maPeriods[0] : Math.max(1, defaultTarget - 5);
        state.pullbacks.push(kind === "ma_to_ma"
          ? { kind: "ma_to_ma", fast: Math.min(defaultFast, Math.max(1, defaultTarget - 1)), target: Math.max(2, defaultTarget), nearPct: 1.0, belowPct: 0.0, fromAbove: true }
          : { kind: "price_to_ma", target: defaultTarget, priceBasis: "low_hold", nearPct: 1.5, belowPct: 0.5, fromAbove: true });
        save();
        renderPullbackRules();
        return;
      }
      if (btn.dataset.mbsPbRemove !== undefined) {
        state.pullbacks.splice(Number(btn.dataset.mbsPbRemove), 1);
        save();
        renderPullbackRules();
        return;
      }
      if (btn === el("reset-scope")) {
        void handleScopeChange("all", "");
        return;
      }
      if (btn.dataset.mbsDisplayMode) {
        state.displayMode = btn.dataset.mbsDisplayMode;
        save();
        for (const b of root.querySelectorAll("[data-mbs-display-mode]")) {
          b.setAttribute("aria-pressed", String(b.dataset.mbsDisplayMode === state.displayMode));
        }
        drawTimeline();
        return;
      }
      if (btn.dataset.mbsDateStep && result?.timeline?.length) {
        const dates = result.timeline.map(r => r.date);
        const cur = dates.indexOf(selectedDate);
        const next = Math.max(0, Math.min(dates.length - 1, cur + Number(btn.dataset.mbsDateStep)));
        if (dates[next] && dates[next] !== selectedDate) {
          selectedDate = dates[next];
          hoverIndex = null;
          void runQuery();
        }
        return;
      }
      if (btn.dataset.mbsCmpMetric) {
        state.compareMetric = btn.dataset.mbsCmpMetric;
        save();
        renderTimelineHeader();
        drawTimeline();
        return;
      }
      if (btn.dataset.mbsCmpRemove) {
        compareGroupIds = compareGroupIds.filter(id => id !== btn.dataset.mbsCmpRemove);
        void runQuery({ keepStocks: true });
        return;
      }
      if (btn.hasAttribute("data-mbs-cmp-clear")) {
        compareGroupIds = [];
        void runQuery({ keepStocks: true });
        return;
      }
      if (btn.dataset.mbsBreakdownCat) {
        state.breakdownCategory = btn.dataset.mbsBreakdownCat;
        save();
        for (const b of root.querySelectorAll("[data-mbs-breakdown-cat]")) {
          b.setAttribute("aria-selected", String(b.dataset.mbsBreakdownCat === state.breakdownCategory));
        }
        void runQuery({ keepStocks: true });
        return;
      }
      if (btn.dataset.mbsBsort) {
        const nextSort = btn.dataset.mbsBsort;
        if (state.breakdownSort === nextSort) {
          state.breakdownOrder = state.breakdownOrder === "desc" ? "asc" : "desc";
        } else {
          state.breakdownSort = nextSort;
          state.breakdownOrder = nextSort === "name" ? "asc" : "desc";
        }
        save();
        void runQuery({ keepStocks: true });
        return;
      }
      if (btn.dataset.mbsFocusGroup) {
        void handleScopeChange(btn.dataset.mbsFocusCat, btn.dataset.mbsFocusGroup);
        return;
      }
      if (btn.dataset.mbsDrillStocks) {
        stockScopeOverride = {
          scopeType: btn.dataset.mbsDrillCat,
          groupId: btn.dataset.mbsDrillStocks,
          label: btn.dataset.mbsDrillName
        };
        state.stockBucket = btn.dataset.mbsDrillBucket || "bull";
        stockPage = 1;
        save();
        void loadStocks(1);
        el("stocks-panel").scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      if (btn === el("stocks-reset-scope")) {
        stockScopeOverride = null;
        stockPage = 1;
        void loadStocks(1);
        return;
      }
      if (btn.dataset.mbsBucket) {
        state.stockBucket = btn.dataset.mbsBucket;
        stockPage = 1;
        save();
        void loadStocks(1);
        return;
      }
      if (btn === el("stock-order")) {
        state.stockOrder = state.stockOrder === "desc" ? "asc" : "desc";
        el("stock-order").textContent = state.stockOrder === "desc" ? "降序 ↓" : "升序 ↑";
        stockPage = 1;
        save();
        void loadStocks(1);
        return;
      }
      if (btn === el("prev") && stockPage > 1) {
        void loadStocks(stockPage - 1);
        return;
      }
      if (btn === el("next") && stocksResult && stockPage * stocksResult.pageSize < stocksResult.total) {
        void loadStocks(stockPage + 1);
        return;
      }
      if (btn.dataset.mbsOpenStock) {
        openStock(btn.dataset.mbsOpenStock, { period: state.period, date: selectedDate });
        return;
      }
      if (btn === el("send-comparison")) {
        const keys = [...new Set((stocksResult?.rows || []).map(r => r.key))];
        if (keys.length) onSendComparison(keys);
        return;
      }
      if (btn === el("add-basket")) {
        const keys = [...new Set((stocksResult?.rows || []).map(r => r.key))];
        if (keys.length) onAddBasket(keys);
        return;
      }
      if (btn.dataset.mbsExport) {
        void downloadCsv(btn.dataset.mbsExport);
      }
    });

    // Timeline SVG interactions (hover, click, keyboard)
    const chartSvg = el("chart");
    chartSvg.addEventListener("pointermove", event => {
      if (!plotted.length) return;
      const rect = chartSvg.getBoundingClientRect();
      if (!rect.width) return;
      const svgX = (event.clientX - rect.left) / rect.width * 960;
      const idx = plotted.length > 1
        ? Math.max(0, Math.min(plotted.length - 1, Math.round((svgX - 58) / (942 - 58) * (plotted.length - 1))))
        : 0;
      showReadout(idx, true);
    });
    chartSvg.addEventListener("pointerleave", () => {
      hoverIndex = null;
      const selIdx = plotted.findIndex(r => r.date === selectedDate);
      if (selIdx >= 0) showReadout(selIdx, false);
    });
    chartSvg.addEventListener("click", () => {
      if (hoverIndex !== null && plotted[hoverIndex] && plotted[hoverIndex].date !== selectedDate) {
        selectedDate = plotted[hoverIndex].date;
        void runQuery();
      }
    });
    chartSvg.addEventListener("keydown", event => {
      if (!plotted.length || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const cur = Math.max(0, plotted.findIndex(r => r.date === selectedDate));
      const next = event.key === "Home" ? 0
        : event.key === "End" ? plotted.length - 1
          : Math.max(0, Math.min(plotted.length - 1, cur + (event.key === "ArrowRight" ? 1 : -1)));
      if (plotted[next] && plotted[next].date !== selectedDate) {
        selectedDate = plotted[next].date;
        hoverIndex = next;
        void runQuery();
      }
    });

    syncControls();

    return {
      activate(value = true) {
        active = Boolean(value);
        if (!active) return;
        syncControls();
        if (!started) void startScan(false);
      },
      groupsChanged() {
        renderGroupPicker();
      },
      scopeChanged() {
        renderGroupPicker();
        if (active && state.scopeType === "list" && started) {
          if (jobId && !running && jobIsFullUniverse && jobFormulaKey === formulaKeyForState()) {
            void runQuery();
          } else {
            void startScan(false);
          }
        }
      },
      syncAdjustment() {
        const current = getAdjustment?.();
        if (!running && !started && ["qfq", "hfq", "none"].includes(current)) {
          state.adjust = current;
          el("adjust").value = current;
        }
      },
      shortcut(key) {
        if (key === "r") { void startScan(true); return true; }
        if (key === "/") { el("stock-search").focus(); return true; }
        return false;
      },
      captureState() {
        return JSON.parse(JSON.stringify(state));
      },
      validateState(value) {
        if (!validSavedState(value)) throw new Error("方案多头均线统计设置无效。");
      },
      restoreState(value) {
        if (!value) return;
        this.validateState(value);
        Object.assign(state, value);
        state.maPeriods = [...new Set(state.maPeriods)].sort((a, b) => a - b);
        save();
        started = false;
        jobId = null;
        result = null;
        stocksResult = null;
        compareGroupIds = [];
        stockScopeOverride = null;
        syncControls();
      }
    };
  }

  window.createMaBullStatistics = createMaBullStatistics;
})();
