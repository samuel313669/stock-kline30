"use strict";
(() => {
  const views = { all: "全部", basic: "基础报价", windows: "区间涨跌／振幅", streak: "连涨连跌", indicators: "指标情况", custom: "自定义" };
  const viewChoices = [["basic", "基础报价", "基础报价"], ["windows", "区间涨跌", "区间涨跌／振幅"], ["streak", "连涨连跌", "连涨连跌"], ["indicators", "指标情况", "指标情况"], ["all", "全部", "全部"], ["custom", "自定义", "自定义"]];
  const fixed = ["order", "code", "name"], widths = { order: 74, code: 108, name: 146 }, stateLabels = { bull: "多头", bear: "空头", neutral: "中性" };
  window.createQuoteTable = ({ root, request, getScope, getGroups, getMembership, getCategory = () => "all", onGroup, onSelect, onProgress, onOpen, onManage, onSave,
    onScopePreset, onSendComparison, onAddBasket, onAddFavorites, getAnalysisContext = () => ({ adjust: "qfq", parameters: {} }), onAdjustment = () => {}, escapeHTML, saved }) => {
    let active = false, signature = null, generation = 0, controller = null, jobId = null, timer = null;
    let prewarm = null, prewarmKey = null, prewarmDirection = -1;
    let instruments = [], quotes = new Map(), loaded = 0, analysed = 0, analysisDone = false, analysisError = "", calendar = [], calendarDate = null, actualDate = null;
    let held = null, switchError = "";
    const shownQuotes = () => held ? held.quotes : quotes;
    const shownLoaded = () => held ? held.loaded : loaded;
    const shownAnalysed = () => held ? held.analysed : analysed;
    const shownAnalysisDone = () => held ? held.analysisDone : analysisDone;
    const shownAnalysisError = () => held ? held.analysisError : analysisError;
    const shownActualDate = () => held ? held.actualDate : actualDate;
    const shownCutoff = () => held ? held.cutoff : cutoff;
    const shownCompletedFields = () => held ? held.completedFields : completedFields;
    const shownCompletedMetrics = () => held ? held.completedMetrics : completedMetrics;
    const shownFailedFields = () => held ? held.failedFields : failedFields;
    const shownFailedMetrics = () => held ? held.failedMetrics : failedMetrics;
    const shownSummaryCache = () => held ? held.summaryCache : summaryCache;
    let page = 0, selectedKey = typeof saved?.selectedKey === "string" ? saved.selectedKey : null;
    let date = typeof saved?.date === "string" ? saved.date : "latest", view = Object.hasOwn(views, saved?.view) ? saved.view : "all";
    let metricIds = Array.isArray(saved?.metricIds) ? saved.metricIds.filter(id => typeof id === "string") : ["macd"];
    let preferences = saved?.views && typeof saved.views === "object" ? saved.views : {};
    let registry = [], columns = [], dragKey = null, suppressSort = false;
    let summaryCache = new Map(), timeContext = null, cutoff = null;
    let filters = saved?.filters && typeof saved.filters === "object" && !Array.isArray(saved.filters) ? saved.filters : {};
    let showColumnSummary = false;
    let patternScanEnabled = false, patternWindow = 60, patternFilter = "all", patternLoading = false, patternLoaded = 0, patternError = "", patternController = null;
    const patternMap = new Map(), patternCache = new Map(), checkedKeys = new Set();
    let cohortCache = null, orderedCache = null, loading = false, analysing = false;
    let completedFields = new Set(), completedMetrics = new Set(), failedFields = new Set(), failedMetrics = new Set();
    const comparisons = { gte: "大于等于 ≥", gt: "大于 >", lte: "小于等于 ≤", lt: "小于 <", eq: "等于 =", between: "区间（含上下限）" };
    const comparisonSigns = { gte: "≥", gt: ">", lte: "≤", lt: "<", eq: "=" };
    if (!preferences[view]) preferences[view] = { sort: saved?.sort || { key: "order", direction: 1 } };
    const $ = selector => root.querySelector(selector), focus = () => $(".quotes-scroll").focus({ preventScroll: true });
    const define = (key, label, category, numeric = false, percent = false) => ({ key, label, category, numeric, percent,
      aggregate: percent ? "percent" : null, signed: percent && !key.endsWith("amplitude"), basis: category === "basic" ? "quote" : "analysis",
      filterType: numeric ? "number" : null, days: key.endsWith(":days") });
    function buildColumns() {
      registry = window.KlineQuoteAnalysis.catalog(getAnalysisContext().parameters).metrics;
      const hints = { bodyChangePct: "当日实体涨幅：（收盘价÷开盘价−1）×100%，不依赖昨收。" + window.KlineQuoteAnalysis.bodyChangeComparison.rule, amplitude: "当日振幅", volume: "成交量（股）", amount: "成交额（元）", asOf: "截至时间" };
      const units = { volume: "股", amount: "元" };
      columns = [["order", "序号"], ["code", "代码"], ["name", "名称"], ["latest", "最新价"], ["changePct", "涨跌幅"], ["bodyChangePct", "实体涨幅"], ["amplitude", "振幅"], ["change", "涨跌额"],
        ["previousClose", "昨收"], ["open", "今开"], ["high", "最高"], ["low", "最低"], ["volume", "成交量"], ["amount", "成交额"], ["asOf", "截至"]]
        .map(([key, label], i) => ({ ...define(key, label, i < 3 ? "fixed" : "basic", i >= 3 && key !== "asOf", ["changePct", "bodyChangePct", "amplitude"].includes(key)),
          ...(hints[key] ? { hint: hints[key] } : {}), ...(units[key] ? { unit: units[key] } : {}) }));
      const windowLabels = [["changePct", "涨跌幅", "涨跌幅"], ["bodyChangePct", "实体涨幅", "实体涨幅"], ["highPct", "最高", "最高涨跌幅"], ["lowPct", "最低", "最低涨跌幅"], ["openPct", "开盘", "开盘涨跌幅"], ["amplitude", "振幅", "振幅"]];
      for (const [n, name] of [[1, "今日"], ["prev", "昨日"], [3, "3日"], [7, "7日"], [13, "13日"], [23, "23日"], [37, "37日"]]) for (const [field, short, full] of windowLabels) columns.push({ ...define(`w${n}:${field}`, name + short, "windows", true, true),
        ...(field === "bodyChangePct" ? { hint: name + full + "。" + window.KlineQuoteAnalysis.bodyChangeComparison.rule } : short === full ? {} : { hint: name + full }) });
      const streakFields = [["direction", "方向"], ["days", "天数", true], ["start", "开始"], ["end", "结束"],
        ["changePct", "累计涨跌幅", true, true], ["amplitude", "振幅", true, true], ["flatContinuation", "平盘延续"]];
      for (const [prefix, title] of [["", "连涨跌·"], ["prev:", "昨日·"]]) for (const [key, label, numeric, percent] of streakFields) columns.push({
        ...define("streak:" + prefix + key, title + label, "streak", numeric, percent), ...(key === "direction" ? { filterType: "choice", choices: ["连涨", "连跌"] } : {}) });
      columns.push(define("analysisAsOf", "分析实际截至", "analysis"), define("provisional", "数据状态", "analysis"));
      const labels = { state: "状态", days: "连续天数", start: "开始", end: "结束", changePct: "区间涨跌幅", amplitude: "区间振幅", active: "当日" };
      for (const metric of registry) {
        const name = metric.name.split(" · ")[0], base = "i:" + metric.id + ":";
        for (const field of metric.stateFields) columns.push({ ...define(base + field, name + "·" + labels[field], "indicators", ["days", "changePct", "amplitude"].includes(field), ["changePct", "amplitude"].includes(field)), metric: metric.id,
          ...(field === "state" ? { filterType: "choice", choices: Object.values(stateLabels) } : {}) });
        if (!metric.stateApplicable) columns.push({ ...define(base + "state", name + "·多空", "indicators"), metric: metric.id });
        for (const label of metric.valueFields) {
          const percent = metric.id === "changeAmplitude" && ["柱值", "振幅"].includes(label);
          columns.push({ ...define(base + "v:" + label, name + "·" + label, "indicators", true, percent), metric: metric.id, signed: percent && label === "柱值" });
        }
        for (const event of metric.states.filter(key => !Object.hasOwn(stateLabels, key))) for (const field of ["active", "days", "start", "end", "changePct", "amplitude"]) columns.push({
          ...define(base + "e:" + event + ":" + field, name + "·" + window.KlineIndicatorStats.labels[event] + "·" + labels[field], "indicators", ["days", "changePct", "amplitude"].includes(field), ["changePct", "amplitude"].includes(field)), metric: metric.id });
      }
    }
    const windowPeriods = ["1", "prev", "3", "7", "13", "23", "37"];
    const windowFieldsByDate = ["changePct", "bodyChangePct", "highPct", "lowPct", "openPct", "amplitude"];
    const windowFieldsByOhlc = ["openPct", "highPct", "lowPct", "changePct", "bodyChangePct", "amplitude"];
    const basicFields = ["latest", "changePct", "bodyChangePct", "amplitude", "change", "previousClose", "open", "high", "low", "volume", "amount", "asOf"];
    const basicFieldsByPrice = ["open", "high", "low", "latest", "changePct", "bodyChangePct", "amplitude", "change", "previousClose", "volume", "amount", "asOf"];
    const streakFields = ["direction", "days", "start", "end", "changePct", "amplitude", "flatContinuation"];
    const streakPrefixes = ["", "prev:"];
    const indicatorStateFields = ["state", "days", "start", "end", "changePct", "amplitude"];
    const indicatorEventFields = ["active", "days", "start", "end", "changePct", "amplitude"];
    const headerChoices = {
      basic: [["group", "默认", "保持最新价、涨跌幅到截至的现有列序"], ["field", "开高低收", "价格列改为今开、最高、最低、最新价，其余列跟在后面"]],
      windows: [["group", "按日期", "同一区间的列排在一起，从今日、昨日到37日"], ["field", "开高低收", "按开盘、最高、最低、收盘涨跌幅、振幅分组，组内从今日到37日"]],
      streak: [["group", "按日期", "先排当前连涨跌的全部字段，再排昨日"], ["field", "按字段", "方向、天数、开始、结束、累计涨跌幅、振幅、平盘延续各组内先当前再昨日"]],
      indicators: [["group", "按指标", "每个指标的列排在一起"], ["field", "按字段", "先排各指标的状态、天数和区间，再按数值名和事件字段分组"]],
      all: [["group", "按分组", "基础报价、区间、连涨跌和指标各自使用原来的分组顺序"], ["field", "按字段", "基础报价和区间按开高低收，连涨跌和指标按字段"]],
      custom: [["group", "按分组", "已显示的基础报价、区间、连涨跌和指标各自使用原来的分组顺序"], ["field", "按字段", "已显示的基础报价和区间按开高低收，连涨跌和指标按字段"]]
    };
    function available() { return columns.filter(col => !col.metric || metricIds.includes(col.metric)); }
    function headerLayout() {
      const value = prefs().headerLayout;
      if (value === "custom") return "custom";
      if (value === "ohlc" || value === "field") return "field";
      return "group";
    }
    function windowHeaderKeys(layout) {
      const fields = layout === "field" ? windowFieldsByOhlc : windowFieldsByDate;
      return layout === "field" ? fields.flatMap(field => windowPeriods.map(period => `w${period}:${field}`)) : windowPeriods.flatMap(period => fields.map(field => `w${period}:${field}`));
    }
    function streakHeaderKeys(layout) {
      return layout === "field" ? streakFields.flatMap(field => streakPrefixes.map(prefix => "streak:" + prefix + field)) : streakPrefixes.flatMap(prefix => streakFields.map(field => "streak:" + prefix + field));
    }
    function indicatorHeaderKeys(layout) {
      const present = available().filter(col => col.category === "indicators").map(col => col.key);
      if (layout !== "field") return present;
      const metrics = registry.filter(metric => metricIds.includes(metric.id)), defined = new Set(present), keys = [];
      const add = key => { if (defined.has(key) && !keys.includes(key)) keys.push(key); };
      for (const field of indicatorStateFields) for (const metric of metrics) add("i:" + metric.id + ":" + field);
      const valueLabels = [];
      for (const metric of metrics) for (const label of metric.valueFields || []) if (!valueLabels.includes(label)) valueLabels.push(label);
      for (const label of valueLabels) for (const metric of metrics) if ((metric.valueFields || []).includes(label)) add("i:" + metric.id + ":v:" + label);
      for (const field of indicatorEventFields) for (const metric of metrics) for (const event of (metric.states || []).filter(key => !Object.hasOwn(stateLabels, key))) add("i:" + metric.id + ":e:" + event + ":" + field);
      for (const key of present) add(key);
      return keys;
    }
    function layoutGroups() {
      const layout = headerLayout();
      if (layout === "custom") return [];
      const categories = view === "all" || view === "custom" ? ["basic", "windows", "streak", "indicators"] : [view];
      const keysFor = { basic: () => layout === "field" ? basicFieldsByPrice : basicFields, windows: () => windowHeaderKeys(layout), streak: () => streakHeaderKeys(layout), indicators: () => indicatorHeaderKeys(layout) };
      return categories.filter(category => keysFor[category]).map(category => keysFor[category]());
    }
    function columnOrder() {
      const allowed = new Set(available().map(col => col.key));
      let order = [...new Set([...(prefs().order || []), ...available().map(col => col.key)])].filter(key => allowed.has(key));
      for (const keys of layoutGroups()) {
        const present = keys.filter(key => allowed.has(key));
        if (!present.length) continue;
        const keySet = new Set(present), without = order.filter(key => !keySet.has(key));
        const at = order.findIndex(key => keySet.has(key));
        without.splice(at < 0 ? without.length : order.slice(0, at).filter(key => !keySet.has(key)).length, 0, ...present);
        order = without;
      }
      return order;
    }
    function preset() { return available().filter(col => col.category === "fixed" || view === "all" || view === "custom" || col.category === view || col.category === "analysis" && view !== "basic").map(col => col.key); }
    function prefs() {
      if (!preferences[view] || typeof preferences[view] !== "object" || Array.isArray(preferences[view])) preferences[view] = {};
      const value = preferences[view];
      if (value.order && !Array.isArray(value.order)) delete value.order;
      if (value.shown && !Array.isArray(value.shown)) delete value.shown;
      if (!value.sort || ![1, -1].includes(value.sort.direction) || columns.length && !available().some(col => col.key === value.sort.key) && !(patternScanEnabled && value.sort.key === "patternDiag")) value.sort = { key: "order", direction: 1 };
      return value;
    }
    function visibleColumns() {
      const shown = new Set(prefs().shown || preset());
      const cols = [true, false].flatMap(isFixed => columnOrder().filter(key => fixed.includes(key) === isFixed && (isFixed || shown.has(key)))).map(key => columns.find(col => col.key === key));
      if (patternScanEnabled) {
        const nameIdx = cols.findIndex(c => c.key === "name");
        const diagCol = { key: "patternDiag", label: "形态诊断", category: "patterns", numeric: true, filterType: null };
        cols.splice(nameIdx >= 0 ? nameIdx + 1 : 3, 0, diagCol);
      }
      return cols;
    }
    function syncHeaderLayout() {
      const node = $("[data-quote-header-order]"), choices = headerChoices[view] || headerChoices.all, layout = headerLayout();
      node.hidden = false;
      for (const button of node.querySelectorAll("[data-quote-header-layout]")) {
        const choice = choices.find(([key]) => key === button.dataset.quoteHeaderLayout);
        if (choice) { button.textContent = choice[1]; button.title = choice[2]; }
        button.setAttribute("aria-pressed", String(button.dataset.quoteHeaderLayout === layout));
      }
    }
    root.innerHTML = `<div class="screener-preset-bar" role="group" aria-label="选股场景预设">
        <button type="button" class="btn" data-screener-preset="favorites" aria-pressed="false">自选监控</button>
        <button type="button" class="btn" data-screener-preset="all" aria-pressed="false">全市场扫描</button>
        <button type="button" class="btn" data-screener-preset="patterns" aria-pressed="false">经典形态扫描 (10类)</button>
        <button type="button" class="btn" data-screener-preset="resonance" aria-pressed="false">银行/石油共振 (60+)</button>
        <button type="button" class="btn" data-screener-preset="technical" aria-pressed="false">技术面多维异动</button>
      </div>
      <header class="quotes-heading"><h2 class="quotes-identity" data-quote-selection>选择股票或指数</h2><div class="quotes-actions"><label>自选组 <select data-quote-group aria-label="报价自选组"></select></label><button type="button" class="btn" data-quote-refresh>刷新报价</button><button type="button" class="btn" data-quote-manage>管理名单</button></div></header>
      <div class="quotes-controls"><div class="quotes-date-step"><button type="button" class="btn" data-quote-day="-1" title="上一交易日 [">‹</button><input type="date" data-quote-date aria-label="统计日期"><button type="button" class="btn" data-quote-day="1" title="下一交易日 ]">›</button><button type="button" class="btn" data-quote-latest title="Home">最新</button></div><span class="quotes-date-label" data-quote-date-label></span><span class="quotes-date-short" data-quote-date-short></span>
      <label class="quotes-adjust">复权 <select data-quote-adjust aria-label="统计复权"><option value="qfq">前复权</option><option value="hfq">后复权</option><option value="none">不复权</option></select></label><div class="quotes-controls-spacer"></div>
      <div class="quotes-view-segments" role="group" aria-label="报价视图">${viewChoices.map(([key, name, title]) => `<button type="button" data-quote-view-choice="${key}" title="${title}" aria-pressed="${key === view}">${name}</button>`).join("")}</div>
      <div class="quotes-view-segments quotes-header-order" data-quote-header-order role="group" aria-label="表头顺序"><button type="button" data-quote-header-layout="group" aria-pressed="true">按分组</button><button type="button" data-quote-header-layout="field" aria-pressed="false">按字段</button><button type="button" data-quote-header-layout="custom" aria-pressed="false" title="保留拖拽或 Alt+左右调整后的表头顺序">自定义</button></div>
      <select data-quote-view hidden aria-hidden="true" tabindex="-1">${Object.entries(views).map(([key, name]) => `<option value="${key}">${name}</option>`).join("")}</select>
      <div class="quotes-tool-actions"><button type="button" class="btn" data-quote-pattern-toggle aria-pressed="false">形态诊断</button><button type="button" class="btn" data-quote-filter-add aria-haspopup="dialog">筛选</button><button type="button" class="btn" data-quote-columns-toggle aria-expanded="false" aria-controls="quote-columns-panel">列显示</button><button type="button" class="btn" data-quote-metrics-toggle aria-expanded="false" aria-controls="quote-metrics-panel">选择指标</button><button type="button" class="btn" data-quote-note-toggle aria-expanded="false" aria-controls="quote-note">统计口径</button></div></div>
      <div class="screener-pattern-bar" data-screener-pattern-bar hidden></div>
      <div class="quotes-panel" id="quote-metrics-panel" data-quote-indicators hidden><input type="search" data-quote-metric-search aria-label="搜索技术指标" placeholder="搜索技术指标"><button type="button" class="btn" data-quote-metric-all>全选指标</button><button type="button" class="btn" data-quote-metric-none>清空指标</button><div data-quote-metrics></div></div>
      <div class="quotes-panel" id="quote-columns-panel" hidden><p class="section-note">拖拽表头调整；聚焦表头按 Alt+←/→ 移动。序号、代码、名称在固定区内调序，其余列在数据区调序。每个报价视图可按分组、按字段或自定义排列，并分别记住。</p><button type="button" class="btn" data-quote-reset-columns>恢复本视图默认列</button><div data-quote-columns></div></div>
      <p id="quote-note" class="section-note quotes-note" hidden>仅读取本地行情与因子。原始报价保留既有口径；统计跟随图表复权及日线参数。区间涨跌包含今日、昨日，以及3、7、13、23、37个交易日。多日窗口和今日包含目标日，昨日是目标日的上一交易日、不含目标日。收盘、开盘、最高、最低涨跌幅和振幅都以该段首日前收为基准；开盘用首根开盘，最高、最低用该段极值。缺一项只留空该项，不向更早日期补齐。平盘不计连涨跌天数且不打断方向。昨日连涨跌截止到目标日的上一交易日，不含目标日，规则与当前段相同。汇总条显示当日涨跌幅的上涨、下跌、平盘家数，以及当日涨跌幅与当日振幅的平均值／中位值。涨跌幅大于 0 为上涨，小于 0 为下跌，等于 0 为平盘。列汇总展开其余百分比列并与表头对齐；均覆盖搜索、筛选后的全部分页，仅纳入目标交易日有效值，零值参与；悬停查看样本数。最新可含盘中暂态。缺失值悬停查看原因。</p>
      <div class="quotes-filter-bar" hidden><span data-quote-filter-status role="status"></span><button type="button" class="text-button" data-quote-filter-clear hidden>清除全部筛选</button><div class="quotes-filter-chips" data-quote-filter-chips></div></div>
      <div class="quotes-summary-bar"><p data-quote-status role="status" aria-live="polite"></p><span class="stock-list-membership" data-quote-membership role="status" hidden></span><div class="quotes-headline"><span class="quotes-metric" title="上涨家数">涨 <b data-quote-count="up"></b></span><span class="quotes-metric" title="下跌家数">跌 <b data-quote-count="down"></b></span><span class="quotes-metric" title="平盘家数">平 <b data-quote-count="flat"></b></span><span class="quotes-metric" title="平均涨跌">均涨跌 <b data-quote-headline="changePct" data-quote-headline-stat="mean"></b></span><span class="quotes-metric" title="中位涨跌">中涨跌 <b data-quote-headline="changePct" data-quote-headline-stat="median"></b></span><span class="quotes-metric" title="平均振幅">均振幅 <b data-quote-headline="amplitude" data-quote-headline-stat="mean"></b></span><span class="quotes-metric" title="中位振幅">中振幅 <b data-quote-headline="amplitude" data-quote-headline-stat="median"></b></span></div><button type="button" class="text-button" data-quote-summary-toggle aria-pressed="false">列汇总</button><button type="button" class="text-button" data-quote-order>恢复名单顺序</button></div>
      <div class="quotes-scroll" tabindex="0" aria-label="股票报价表；上下键选股，Enter打开行情，Esc返回"><table class="quotes-table"><thead><tr data-quote-headers></tr><tr data-quote-summary="mean" aria-label="平均值" hidden></tr><tr data-quote-summary="median" aria-label="中位值" hidden></tr></thead><tbody></tbody></table></div>
      <footer class="quotes-pagination"><button type="button" class="btn" data-quote-prev>上一页</button><span data-quote-page></span><button type="button" class="btn" data-quote-next>下一页</button><span class="quotes-key-hint" title="[ ] 前／后交易日 · Home 最新 · Enter 打开行情 · Ins 加入名单 · Esc 返回"><kbd>[</kbd> <kbd>]</kbd> · <kbd>Home</kbd> · <kbd>Enter</kbd> · <kbd>Ins</kbd> · <kbd>Esc</kbd></span></footer>
      <div class="screener-batch-bar" data-screener-batch-bar hidden></div>
      <dialog class="quotes-filter-dialog" data-quote-filter-dialog aria-labelledby="quote-filter-title"><form data-quote-filter-form novalidate><div class="section-heading"><h3 id="quote-filter-title">列值筛选</h3><button type="button" class="btn" data-quote-filter-close>关闭</button></div><p class="section-note">按完整名单筛选，多个列条件须同时满足；同列勾选的状态满足任意一项即可。隐藏列的条件仍生效。</p>
      <label class="quotes-filter-field">筛选列<select data-quote-filter-field aria-label="筛选列"></select></label>
      <div data-quote-filter-number><label class="quotes-filter-field">比较方式<select data-quote-filter-op aria-label="筛选比较方式">${Object.entries(comparisons).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label><div class="quotes-filter-bounds"><label class="quotes-filter-field"><span data-quote-filter-value-label>数值</span><input type="number" step="any" data-quote-filter-value aria-label="筛选数值"></label><label class="quotes-filter-field" data-quote-filter-upper-label hidden>上限<input type="number" step="any" data-quote-filter-upper aria-label="筛选上限"></label></div></div>
      <fieldset data-quote-filter-choices hidden><legend>选择状态</legend><div data-quote-filter-choice-list></div></fieldset><p class="section-note" data-quote-filter-unit></p><p class="quotes-filter-error" data-quote-filter-error role="alert"></p><div class="quotes-filter-actions"><button type="submit" class="btn">应用筛选</button><button type="button" class="btn" data-quote-filter-remove-current>清除此列筛选</button></div></form></dialog>`;
    function ready(col) { return !instruments.length || (col.category === "patterns" ? (!patternLoading && !loading) : col.category === "basic" ? shownLoaded() >= instruments.length : col.category === "fixed" || (col.metric ? shownCompletedMetrics().has(col.metric) : shownCompletedFields().has(col.category))); }
    function failed(col) { return col.metric ? shownFailedMetrics().has(col.metric) : shownFailedFields().has(col.category); }
    function invalidateResults() {
      cohortCache = null; orderedCache = null; summaryCache.clear(); timeContext = null;
      if (held) { held.summaryCache.clear(); held.timeContext = null; }
    }
    function validRule(col, rule) {
      if (!rule || typeof rule !== "object") return false;
      if (col.filterType === "choice") return rule.op === "in" && Array.isArray(rule.values) && rule.values.length > 0 && rule.values.every(value => col.choices.includes(value));
      return col.filterType === "number" && Object.hasOwn(comparisons, rule.op) && Number.isFinite(rule.value)
        && (!col.days || Number.isInteger(rule.value) && rule.value >= 0)
        && (rule.op !== "between" || Number.isFinite(rule.upper) && rule.upper >= rule.value && (!col.days || Number.isInteger(rule.upper) && rule.upper >= 0));
    }
    function activeFilters() { return available().filter(col => validRule(col, filters[col.key])).map(col => ({ col, rule: filters[col.key] })); }
    function cohort() {
      if (cohortCache) return cohortCache;
      const rules = activeFilters(), pending = rules.some(({ col }) => !ready(col) && !failed(col));
      const stocks = pending ? [] : instruments.filter(stock => {
        if (patternScanEnabled && patternFilter !== "all") {
          const p = patternMap.get(stock.key);
          if (patternFilter === "matched" && !p?.matched) return false;
          else if (patternFilter === "top" && !(p?.matched && p?.side === "top")) return false;
          else if (!["matched", "top"].includes(patternFilter) && !(p?.matched && p?.type === patternFilter)) return false;
        }
        if (!rules.length) return true;
        return rules.every(({ col, rule }) => {
          const row = shownQuotes().get(stock.key), value = row?.[col.key];
          if (failed(col) || !row || !onTargetDate(row, col.basis)) return false;
          if (col.filterType === "choice") return rule.values.includes(value);
          if (typeof value !== "number" || !Number.isFinite(value)) return false;
          return rule.op === "gte" ? value >= rule.value : rule.op === "gt" ? value > rule.value : rule.op === "lte" ? value <= rule.value
            : rule.op === "lt" ? value < rule.value : rule.op === "eq" ? value === rule.value : value >= rule.value && value <= rule.upper;
        });
      });
      return cohortCache = { stocks, pending, rules, keys: new Set(stocks.map(stock => stock.key)) };
    }
    function useActualDate(value) {
      if (value && (date !== "latest" || !actualDate || value > actualDate)) {
        actualDate = value; timeContext = null;
      }
    }
    function onTargetDate(row, basis) {
      const asOf = basis === "quote" ? row.asOf : row.analysisAsOf;
      const day = basis === "quote" ? row.date : row.analysisDate;
      const currentDate = shownActualDate();
      return !!currentDate && (day || asOf?.slice(0, 10)) === currentDate && (!asOf || asOf.slice(0, 10) === currentDate);
    }
    function dataTimeContext() {
      const cached = held ? held.timeContext : timeContext;
      if (cached) return cached;
      let first = null, last = null, provisional = false;
      for (const stock of cohort().stocks) for (const basis of ["quote", "analysis"]) {
        const row = shownQuotes().get(stock.key);
        if (!row) continue;
        const asOf = basis === "quote" ? row.asOf : row.analysisAsOf;
        if (!asOf || !onTargetDate(row, basis)) continue;
        if (!first || asOf < first) first = asOf;
        if (!last || asOf > last) last = asOf;
        provisional ||= basis === "quote" ? row.quoteProvisional : row.analysisProvisional;
      }
      const value = { first, last, provisional };
      if (held) held.timeContext = value; else timeContext = value;
      return value;
    }
    function aggregate(col) {
      if (cohort().pending || !ready(col) && !failed(col)) return { pending: true };
      const cache = shownSummaryCache(), key = shownActualDate() + ":" + col.key;
      if (cache.has(key)) return cache.get(key);
      const samples = [];
      let up = 0, down = 0, flat = 0;
      if (ready(col)) {
        for (const stock of cohort().stocks) {
          const row = shownQuotes().get(stock.key), value = row?.[col.key];
          if (row && onTargetDate(row, col.basis) && typeof value === "number" && Number.isFinite(value)) {
            samples.push(value);
            if (value > 0) up += 1; else if (value < 0) down += 1; else flat += 1;
          }
        }
      }
      samples.sort((a, b) => a - b);
      const count = samples.length, middle = Math.floor(count / 2);
      // Scale each term before summing so finite inputs cannot overflow the mean.
      const result = { count, up, down, flat, mean: count ? samples.reduce((sum, value) => sum + value / count, 0) : null,
        median: count ? count % 2 ? samples[middle] : samples[middle - 1] / 2 + samples[middle] / 2 : null };
      cache.set(key, result);
      return result;
    }
    function summaryTitle(col, stat, result, total, context) {
      const label = stat === "mean" ? "平均值" : "中位值";
      return `${col.label}·${label}；${result.pending ? "全名单数据加载中；有效样本数待确定" : "有效样本 " + result.count}／名单总数 ${total}；${context}${failed(col) && shownAnalysisError() ? "；分析失败：" + shownAnalysisError() : ""}`;
    }
    const isBodyChange = col => col?.key === "bodyChangePct" || col?.key.endsWith(":bodyChangePct");
    function summaryText(result, value, col) { return result.pending ? "计算中" : value == null ? "—" : (isBodyChange(col) && value > 0 ? "+" : "") + value.toFixed(2) + "%"; }
    function renderSummary(cols, fixedStyle) {
      const group = cohort(), total = group.pending ? "待确定" : group.stocks.length;
      const times = dataTimeContext(), context = `实际交易日 ${shownActualDate() || "待确定"}；数据截至 ${times.first || "—"}${times.last && times.last !== times.first ? " 至 " + times.last : ""}；${times.provisional ? "暂态／未收盘" : "收盘数据"}；统一截至 ${shownCutoff() || "待确定"}`;
      for (const [stat, label] of [["mean", "平均值"], ["median", "中位值"]]) {
        const row = $(`[data-quote-summary="${stat}"]`);
        row.hidden = !showColumnSummary;
        row.innerHTML = cols.map(col => {
          const style = fixedStyle.get(col.key)?.replace("z-index:2", "z-index:4") || "";
          if (!col.aggregate) return `<${col.key === "name" ? 'th scope="row"' : "td"} data-quote-summary-field="${escapeHTML(col.key)}" style="${style}">${col.key === "name" ? label : ""}</${col.key === "name" ? "th" : "td"}>`;
          const result = aggregate(col), value = result[stat];
          const sign = col.signed && value > 0 ? "up" : col.signed && value < 0 ? "down" : "";
          return `<td data-quote-summary-field="${escapeHTML(col.key)}" data-valid-count="${result.count ?? ""}" data-total-count="${group.pending ? "" : total}" class="${sign}" title="${escapeHTML(summaryTitle(col, stat, result, total, context))}">${summaryText(result, value, col)}</td>`;
        }).join("");
      }
      for (const key of ["changePct", "amplitude"]) {
        const col = columns.find(item => item.key === key); if (!col) continue;
        const result = aggregate(col);
        for (const stat of ["mean", "median"]) {
          const node = $(`[data-quote-headline="${key}"][data-quote-headline-stat="${stat}"]`), value = result[stat];
          node.className = col.signed && value > 0 ? "up" : col.signed && value < 0 ? "down" : "";
          node.title = summaryTitle(col, stat, result, total, context);
          node.textContent = summaryText(result, value);
        }
        if (key === "changePct") {
          const countTitle = `当日涨跌幅·家数；${result.pending ? "全名单数据加载中；有效样本数待确定" : `上涨 ${result.up}、下跌 ${result.down}、平盘 ${result.flat}；涨跌幅大于 0 为上涨，小于 0 为下跌，等于 0 为平盘；有效样本 ${result.count}／名单总数 ${total}`}；${context}${failed(col) && shownAnalysisError() ? "；分析失败：" + shownAnalysisError() : ""}`;
          for (const kind of ["up", "down", "flat"]) {
            const node = $(`[data-quote-count="${kind}"]`);
            node.className = kind === "flat" ? "" : kind;
            node.title = countTitle;
            node.textContent = result.pending ? "计算中" : String(result[kind]);
          }
        }
      }
      $("[data-quote-summary-toggle]").setAttribute("aria-pressed", String(showColumnSummary));
    }
    function ordered() {
      const sort = prefs().sort, key = sort.key + ":" + sort.direction;
      if (orderedCache?.key === key) return orderedCache.rows;
      const group = cohort(), rows = instruments.flatMap((stock, order) => {
        if (!group.keys.has(stock.key)) return [];
        const p = patternMap.get(stock.key);
        return [{ ...stock, ...shownQuotes().get(stock.key), order, patternDiag: p?.matched ? p.fitPct : p?.status === "none" ? -1 : null, patternRow: p || null }];
      });
      orderedCache = { key, rows };
      if (sort.key === "order") return sort.direction === 1 ? rows : rows.reverse();
      const col = columns.find(col => col.key === sort.key);
      if (col?.numeric && !ready(col) && sort.key !== "patternDiag") return rows;
      return rows.sort((a, b) => {
        const av = a[sort.key], bv = b[sort.key];
        if (av == null || bv == null) return av == null && bv == null ? a.order - b.order : av == null ? 1 : -1;
        return (typeof av === "number" ? av - bv : String(av).localeCompare(String(bv), "zh-CN")) * sort.direction || a.order - b.order;
      });
    }
    function renderTools() {
      const search = $("[data-quote-metric-search]").value.trim().toLowerCase();
      $("[data-quote-metrics]").innerHTML = registry.filter(metric => (metric.id + metric.name + metric.group).toLowerCase().includes(search)).map(metric => `<label title="${escapeHTML(metric.rule)}"><input type="checkbox" data-quote-metric="${metric.id}" ${metricIds.includes(metric.id) ? "checked" : ""}>${escapeHTML(metric.name)} <small>${escapeHTML(metric.group)}</small></label>`).join("");
      const shown = new Set(visibleColumns().map(col => col.key));
      $("[data-quote-columns]").innerHTML = available().map(col => `<label${col.hint ? ` title="${escapeHTML(col.hint)}"` : ""}><input type="checkbox" data-quote-visible="${escapeHTML(col.key)}" ${shown.has(col.key) ? "checked" : ""} ${fixed.includes(col.key) ? "disabled" : ""}>${escapeHTML(col.label)}</label>`).join("");
    }
    function filterDescription(col, rule) {
      const unit = col.percent ? "%" : col.days ? "天" : "";
      return col.label + (col.filterType === "choice" ? "：" + rule.values.join("／") : rule.op === "between"
        ? `：${rule.value}${unit}～${rule.upper}${unit}` : ` ${comparisonSigns[rule.op]} ${rule.value}${unit}`);
    }
    function renderFilterStatus(group) {
      $(".quotes-filter-bar").hidden = !group.rules.length;
      $("[data-quote-filter-status]").textContent = !group.rules.length ? "" : group.pending
        ? `列筛选计算中 · ${group.rules.length} 个条件` : `符合条件 ${group.stocks.length} / ${instruments.length} 项 · ${group.rules.length} 个条件`;
      $("[data-quote-filter-clear]").hidden = !group.rules.length;
      $("[data-quote-filter-chips]").hidden = !group.rules.length;
      $("[data-quote-filter-chips]").innerHTML = group.rules.map(({ col, rule }) => `<span class="quote-filter-chip"><button type="button" data-quote-filter-open="${escapeHTML(col.key)}">${escapeHTML(filterDescription(col, rule))}</button><button type="button" data-quote-filter-remove="${escapeHTML(col.key)}" aria-label="移除${escapeHTML(col.label)}筛选">×</button></span>`).join("");
    }
    function pruneFilters() {
      const allowed = new Set(available().filter(col => col.filterType).map(col => col.key));
      filters = Object.fromEntries(Object.entries(filters).filter(([key]) => allowed.has(key)));
      invalidateResults();
    }
    function filterChanged() { invalidateResults(); page = 0; onSave(); updateColumns(); }
    function editorColumn() { return available().find(col => col.key === $("[data-quote-filter-field]").value && col.filterType); }
    function updateFilterComparison() {
      const col = editorColumn(), range = $("[data-quote-filter-op]").value === "between";
      $("[data-quote-filter-upper-label]").hidden = !range;
      $("[data-quote-filter-value-label]").textContent = (range ? "下限" : "数值") + (col?.percent ? " / %" : col?.days ? " / 天" : "");
    }
    function renderFilterEditor() {
      const col = editorColumn(); if (!col) return;
      const rule = validRule(col, filters[col.key]) ? filters[col.key] : null;
      $("[data-quote-filter-number]").hidden = col.filterType !== "number";
      $("[data-quote-filter-choices]").hidden = col.filterType !== "choice";
      $("[data-quote-filter-op]").value = rule && rule.op !== "in" ? rule.op : "gte";
      $("[data-quote-filter-value]").value = rule?.value ?? "";
      $("[data-quote-filter-upper]").value = rule?.upper ?? "";
      for (const input of [$("[data-quote-filter-value]"), $("[data-quote-filter-upper]")]) {
        input.step = col.days ? "1" : "any";
        if (col.days) input.min = "0"; else input.removeAttribute("min");
      }
      $("[data-quote-filter-choice-list]").innerHTML = (col.choices || []).map(value => `<label><input type="checkbox" data-quote-filter-choice value="${escapeHTML(value)}" ${rule?.values?.includes(value) ? "checked" : ""}>${escapeHTML(value)}</label>`).join("");
      $("[data-quote-filter-unit]").textContent = col.filterType === "choice" ? "缺失或不适用的状态不参与匹配。" : col.days ? "天数须为非负整数，零天可以参与筛选。" : col.percent ? "按未舍入的百分比筛选，填写 3 表示 3%；允许负数和零。" : `按未舍入的列数值筛选${col.unit ? "，单位为" + col.unit : ""}，缺失值不参与匹配。`;
      $("[data-quote-filter-remove-current]").disabled = !rule;
      $("[data-quote-filter-error]").textContent = "";
      updateFilterComparison();
    }
    function openFilter(key = "changePct") {
      const options = available().filter(col => col.filterType);
      $("[data-quote-filter-field]").replaceChildren(...options.map(col => new Option(col.label, col.key)));
      $("[data-quote-filter-field]").value = options.some(col => col.key === key) ? key : options[0]?.key || "";
      renderFilterEditor();
      $("[data-quote-filter-dialog]").showModal();
      $("[data-quote-filter-field]").focus();
    }
    function closeFilter() { $("[data-quote-filter-dialog]").close(); $("[data-quote-filter-add]").focus({ preventScroll: true }); }
    function applyFilter(event) {
      event.preventDefault();
      const col = editorColumn(); if (!col) return;
      let rule;
      if (col.filterType === "choice") rule = { op: "in", values: [...root.querySelectorAll("[data-quote-filter-choice]:checked")].map(input => input.value) };
      else {
        const input = $("[data-quote-filter-value]"), upper = $("[data-quote-filter-upper]");
        rule = { op: $("[data-quote-filter-op]").value, value: input.value.trim() && !input.validity.badInput ? Number(input.value) : null };
        if (rule.op === "between") rule.upper = upper.value.trim() && !upper.validity.badInput ? Number(upper.value) : null;
      }
      if (!validRule(col, rule)) {
        $("[data-quote-filter-error]").textContent = col.filterType === "choice" ? "请至少勾选一种状态。" : col.days ? "请输入非负整数天数；区间上限不能小于下限。" : "请输入有效数值；区间上限不能小于下限。";
        return;
      }
      filters = { ...filters, [col.key]: rule }; closeFilter(); filterChanged();
    }
    function shortScope(label) {
      if (label.startsWith("全局搜索")) return "搜索" + label.slice(4);
      const parts = label.split(" / ");
      return parts.length > 1 ? parts.slice(1).join(" / ") : label;
    }
    function statusCaption() {
      const full = getScope().label, total = instruments.length;
      const detail = `${full} · 已加载 ${loaded} / ${total} 项 · 分析 ${analysed} / ${total}${analysisDone ? " 完成" : " 进行中"}${analysisError ? " · " + analysisError : ""}`;
      if (held) {
        const shownTotal = held.quotes.size || total;
        const progress = held.loaded < shownTotal ? `${shortScope(full)} · ${held.loaded}/${shownTotal} 项` : !held.analysisDone ? `${shortScope(full)} · ${shownTotal} 项 · 分析 ${held.analysed}/${shownTotal}` : `${shortScope(full)} · ${shownTotal} 项 · 分析完成`;
        return { text: progress + " · 正在切换日期" + (switchError ? " · " + switchError : ""), detail };
      }
      const progress = loaded < total ? `${shortScope(full)} · ${loaded}/${total} 项` : !analysisDone ? `${shortScope(full)} · ${total} 项 · 分析 ${analysed}/${total}` : `${shortScope(full)} · ${total} 项 · 分析完成`;
      return { text: progress + (analysisError ? " · " + analysisError : ""), detail };
    }
    function dateCaption() {
      if (held?.caption) return held.caption;
      const times = dataTimeContext(), day = actualDate || (date === "latest" ? "" : date);
      if (!day) return "计算中";
      if (date !== "latest") return `${day} 收盘`;
      if (!times.first) return day;
      const start = String(times.first).slice(11, 16);
      const end = times.last && times.last !== times.first ? String(times.last).slice(11, 16) : "";
      return `${day} ${end ? start + "～" + end : start} ${times.provisional ? "暂态" : "收盘"}`;
    }
    function render() {
      syncHeaderLayout();
      const rows = ordered(), pages = Math.max(1, Math.ceil(rows.length / 100)), cols = visibleColumns(), sort = prefs().sort;
      const group = cohort();
      if (!group.pending && !group.keys.has(selectedKey) && (group.rules.length || (patternScanEnabled && patternFilter !== "all") || selectedKey == null)) {
        const nextKey = rows[0]?.key || null;
        if (nextKey !== selectedKey) { selectedKey = nextKey; onSelect(selectedKey); onSave(); }
      }
      page = Math.max(0, Math.min(page, pages - 1));
      const narrow = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches;
      const usedWidths = narrow ? { order: 64, code: 108, name: 80 } : widths;
      let left = 0;
      const fixedStyle = new Map(cols.filter(col => fixed.includes(col.key)).map(col => {
        if (narrow && col.key === "order") return [col.key, "display:none;width:0;min-width:0;max-width:0;padding:0;border:0;"];
        const style = `position:sticky;left:${left}px;width:${usedWidths[col.key]}px;min-width:${usedWidths[col.key]}px;max-width:${usedWidths[col.key]}px;z-index:2;`;
        left += usedWidths[col.key]; return [col.key, style];
      }));
      $("[data-quote-headers]").innerHTML = cols.map(col => { const name = col.hint || col.label; return `<th scope="col" draggable="${col.key === "patternDiag" ? "false" : "true"}" data-quote-column="${escapeHTML(col.key)}" style="${fixedStyle.get(col.key)?.replace("z-index:2", "z-index:5") || ""}" aria-sort="${sort.key === col.key ? sort.direction === 1 ? "ascending" : "descending" : "none"}"><div class="quotes-column-heading"><button type="button" data-quote-sort="${escapeHTML(col.key)}" ${col.numeric && !ready(col) ? "disabled" : ""}${col.hint ? ` title="${escapeHTML(col.hint)}"` : ""}>${escapeHTML(col.label)}</button>${col.filterType ? `<button type="button" class="quote-filter-trigger" data-quote-filter-open="${escapeHTML(col.key)}" aria-label="筛选${escapeHTML(name)}" aria-haspopup="dialog" aria-pressed="${validRule(col, filters[col.key])}" title="筛选${escapeHTML(name)}">筛</button>` : ""}</div></th>`; }).join("");
      renderSummary(cols, fixedStyle);
      $("tbody").innerHTML = rows.slice(page * 100, page * 100 + 100).map(row => `<tr data-quote-key="${escapeHTML(row.key)}" aria-selected="${row.key === selectedKey}">${cols.map(col => {
        const key = col.key, value = key === "order" ? row.order + 1 : row[key];
        const provisional = row.provisional === true || row.provisional === "暂态／未收盘";
        let formatted = "—", reason = row.missing?.[key] || (col.category === "basic" ? row.error : row.analysisError) || (value == null ? col.category === "basic" ? "本地行情缺少有效数值。" : analysisDone ? "目标日行情、必要因子或暖机样本缺失。" : "正在分析本地日线…" : "");
        if (value != null && key === "asOf") {
          const full = String(value).slice(0, 19).replace("T", " ");
          formatted = String(value).slice(11, 16) + (provisional ? " 暂态" : "");
          reason = full + (provisional ? " 暂态" : " 收盘") + (reason ? " · " + reason : "");
        } else if (value != null && key === "analysisAsOf") formatted = String(value).slice(0, 19).replace("T", " ") + (provisional ? "（暂态）" : "");
        else if (value != null) formatted = col.numeric ? Number(value).toLocaleString("zh-CN", { minimumFractionDigits: key === "volume" || key === "amount" || key.endsWith(":days") ? 0 : 2, maximumFractionDigits: key === "volume" || key.endsWith(":days") ? 0 : 2 }) + (col.percent ? "%" : "") : String(value);
        if (Number.isFinite(value) && isBodyChange(col)) formatted = (value > 0 ? "+" : "") + value.toFixed(2) + "%";
        const signValue = ["latest", "change", "changePct"].includes(key) ? row.change : col.signed ? value : null;
        const sign = signValue > 0 ? "up" : signValue < 0 ? "down" : "";
        const heat = key === "changePct" && sign ? " heat" : "";
        let comparison = "";
        if (isBodyChange(col)) {
          const referenceKey = key === "bodyChangePct" ? "changePct" : key.replace(":bodyChangePct", ":changePct");
          const reference = row[referenceKey], result = window.KlineQuoteAnalysis.compareBodyChange(value, reference);
          comparison = ` body-comparison-${result}`;
          const referenceText = Number.isFinite(reference) ? (reference > 0 ? "+" : "") + reference.toFixed(2) + "%"
            : "—（" + (row.missing?.[referenceKey] || "前收、行情或必要因子缺失／无效") + "）";
          reason = [reason, `参考涨跌幅 ${referenceText}；${window.KlineQuoteAnalysis.bodyChangeComparison.labels[result]}`, window.KlineQuoteAnalysis.bodyChangeComparison.rule].filter(Boolean).join("；");
        }
        const missing = value == null ? " is-missing" : "";
        if (key === "order") {
          const checkHtml = narrow ? "" : `<input type="checkbox" class="screener-row-check" data-quote-check="${escapeHTML(row.key)}" ${checkedKeys.has(row.key) ? "checked" : ""} aria-label="勾选 ${escapeHTML(row.name)}">`;
          return `<td data-field="order" style="${fixedStyle.get(key) || ""}" title="${escapeHTML(reason)}"><span class="screener-order-wrap">${checkHtml}<span>${escapeHTML(formatted)}</span></span></td>`;
        }
        if (key === "code" && narrow) {
          return `<td data-field="code" style="${fixedStyle.get(key) || ""}" title="${escapeHTML(reason)}"><span class="screener-order-wrap"><input type="checkbox" class="screener-row-check" data-quote-check="${escapeHTML(row.key)}" ${checkedKeys.has(row.key) ? "checked" : ""} aria-label="勾选 ${escapeHTML(row.name)}"><span>${escapeHTML(formatted)}</span></span></td>`;
        }
        if (key === "name") {
          return `<td data-field="name" style="${fixedStyle.get(key) || ""}" title="${escapeHTML(reason)}"><span class="screener-name-wrap"><span>${escapeHTML(formatted)}</span><button type="button" class="text-button screener-open-btn" data-quote-open="${escapeHTML(row.key)}" title="打开个股精研">精研 ›</button></span></td>`;
        }
        if (key === "patternDiag") {
          const p = row.patternRow;
          const scanning = patternLoading || loading;
          const pct = Number.isFinite(p?.fitPct) ? Math.max(0, Math.min(100, p.fitPct)) : null;
          const badgeCls = p?.matched ? (p.side === "top" ? "down" : "up") : "flat";
          const label = !p ? (scanning ? "扫描中…" : "—") : p.matched ? p.label : p.status === "unavailable" ? "—" : "未命形态";
          const pTitle = p?.reason || (scanning ? "正在等待行情加载并扫描日线形态…" : "点击或开启经典形态扫描");
          return `<td data-field="patternDiag" title="${escapeHTML(pTitle)}"><span class="screener-pattern-wrap"><span class="pattern-badge ${badgeCls}">${escapeHTML(label)}</span>${pct !== null ? `<span class="pattern-fit-track"><span class="pattern-fit-fill" style="width:${pct.toFixed(1)}%"></span></span><small class="mono">${pct.toFixed(1)}%</small>` : ""}</span></td>`;
        }
        return `<td data-field="${escapeHTML(key)}" style="${fixedStyle.get(key) || ""}" class="${sign}${heat}${comparison}${missing}" title="${escapeHTML(reason)}">${escapeHTML(formatted)}</td>`;
      }).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}" class="quotes-empty">${group.pending ? "列筛选计算中，等待完整名单数据…" : (group.rules.length || (patternScanEnabled && patternFilter !== "all")) ? "没有股票符合当前筛选条件，可修改条件或清除筛选。" : "当前名单没有匹配对象，可切换自选组、筛选或管理名单。"}</td></tr>`;
      renderScreenerChrome();
      const status = statusCaption(), statusNode = $("[data-quote-status]");
      statusNode.textContent = status.text; statusNode.title = status.detail;
      renderFilterStatus(group);
      root.setAttribute("aria-busy", String(held ? loading : loaded < instruments.length || !analysisDone));
      $("[data-quote-page]").textContent = `${page + 1} / ${pages} · 每页100项`;
      $("[data-quote-prev]").disabled = page === 0; $("[data-quote-next]").disabled = page === pages - 1;
      $("[data-quote-date]").value = date === "latest" ? "" : date;
      const caption = dateCaption();
      $("[data-quote-date-label]").textContent = caption;
      $("[data-quote-date-short]").textContent = caption;
      $("[data-quote-date-label]").title = $("[data-quote-date-short]").title = `统一北京时间截至 ${cutoff || "待确定"}；各行数据可能缺失或停留在更早日期，汇总仅纳入目标交易日。`;
      $("[data-quote-view]").value = view; $("[data-quote-adjust]").value = getAnalysisContext().adjust;
      for (const button of root.querySelectorAll("[data-quote-view-choice]")) button.setAttribute("aria-pressed", String(button.dataset.quoteViewChoice === view));
      const groups = getGroups(), picker = $("[data-quote-group]"), options = JSON.stringify(groups.names);
      if (picker.dataset.options !== options) { picker.replaceChildren(...groups.names.map((name, i) => new Option(`${i + 1} · ${name}`, String(i)))); picker.dataset.options = options; }
      picker.value = String(groups.active);
      const selected = instruments.find(stock => stock.key === selectedKey), membership = getMembership(selectedKey), badge = $("[data-quote-membership]");
      $("[data-quote-selection]").innerHTML = selected ? `${escapeHTML(selected.name)}<span>${escapeHTML(selected.code)}</span>` : "选择股票或指数";
      badge.hidden = !selected; badge.dataset.inList = String(membership.included); badge.textContent = membership.included ? "在列" : "未入列";
      badge.title = membership.label + " · 包含全部分页，不受全局搜索影响" + (membership.included ? "" : " · 按 Ins 添加到当前列表");
    }
    function select(key, { reveal = true } = {}) {
      if (!cohort().keys.has(key)) return;
      selectedKey = key;
      if (reveal) page = Math.floor(ordered().findIndex(stock => stock.key === key) / 100);
      render(); onSelect(key); onSave();
      if (reveal) $(`[data-quote-key="${key}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    function cancelJob(id) { if (id) request(`/api/quotes/analysis/jobs/${id}/cancel`, { method: "POST", body: {} }).catch(() => {}); }
    function stopPrewarm() {
      const previous = prewarm; prewarm = null; prewarmKey = null;
      if (!previous) return;
      clearTimeout(previous.timer); previous.resolve?.(); previous.controller.abort(); cancelJob(previous.jobId); previous.jobId = null;
    }
    function renderScreenerChrome() {
      const cat = getCategory?.() || "all";
      const activePreset = patternScanEnabled ? "patterns" : cat === "favorites" ? "favorites" : cat === "resonance" ? "resonance" : view === "indicators" ? "technical" : "all";
      for (const btn of root.querySelectorAll("[data-screener-preset]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.screenerPreset === activePreset));
      }
      const toggleBtn = $("[data-quote-pattern-toggle]");
      if (toggleBtn) toggleBtn.setAttribute("aria-pressed", String(patternScanEnabled));
      const patternBar = $("[data-screener-pattern-bar]");
      if (patternBar) {
        patternBar.hidden = !patternScanEnabled;
        if (patternScanEnabled) {
          const stockTotal = instruments.filter(s => /^\d{6}$/.test(s.key)).length;
          const filterChoices = [["all", "全部形态"], ["matched", "仅看命中"], ["rounding-bottom", "圆弧底"], ["double-bottom", "双底(W底)"], ["head-shoulders-bottom", "头肩底"], ["triple-bottom", "三重底"], ["v-bottom", "V形底"], ["top", "顶部形态"]];
          const statusText = patternError
            ? escapeHTML("扫描失败：" + patternError)
            : loading
              ? `等待行情加载后扫描（0/${stockTotal}）`
              : patternLoading
                ? `扫描中 ${patternLoaded}/${stockTotal}`
                : `已诊断 ${patternLoaded}/${stockTotal}`;
          patternBar.innerHTML = `<div class="screener-pattern-filters" role="group" aria-label="形态筛选">${filterChoices.map(([key, label]) => `<button type="button" class="btn" data-pattern-filter="${key}" aria-pressed="${patternFilter === key}">${label}</button>`).join("")}</div><span class="section-note mono">形态回看 ${patternWindow}日 · ${statusText}</span>`;
        }
      }
      const batchBar = $("[data-screener-batch-bar]");
      if (batchBar) {
        const count = checkedKeys.size;
        batchBar.hidden = count === 0;
        if (count > 0) {
          const sampleNames = [...checkedKeys].slice(0, 3).map(k => instruments.find(s => s.key === k)?.name || k).join(" · ");
          batchBar.innerHTML = `<div class="screener-batch-info"><span class="badge gold">已勾选 <b class="mono">${count}</b> 只</span><span class="section-note">${escapeHTML(sampleNames)}${count > 3 ? " …" : ""}</span></div>
          <div class="screener-batch-actions">
            <button type="button" class="btn primary" data-screener-send-comparison>一键送入同图对比 ›</button>
            <button type="button" class="btn" data-screener-add-basket>加入标的篮子</button>
            <button type="button" class="btn" data-screener-add-favorites>加入当前自选组</button>
            <button type="button" class="text-button" data-screener-clear-selection>清空选择</button>
          </div>`;
        }
      }
    }
    function stopPatternScan() {
      patternController?.abort();
      patternController = null;
      patternLoading = false;
    }
    async function runPatternScan() {
      stopPatternScan();
      patternMap.clear();
      patternLoaded = 0;
      patternError = "";
      if (!active || !patternScanEnabled) { render(); return; }
      const stockKeys = instruments.filter(s => /^\d{6}$/.test(s.key)).map(s => s.key);
      if (!stockKeys.length) { render(); return; }
      const adjust = getAnalysisContext().adjust;
      const cachePrefix = `${actualDate || date}|${adjust}|${patternWindow}|`;
      const pending = [];
      for (const key of stockKeys) {
        const cached = patternCache.get(cachePrefix + key);
        if (cached) { patternMap.set(key, cached); patternLoaded++; }
        else pending.push(key);
      }
      if (!pending.length) { invalidateResults(); render(); return; }
      patternLoading = true;
      const abort = new AbortController();
      patternController = abort;
      const version = generation;
      render();
      try {
        for (let i = 0; i < pending.length; i += 40) {
          if (!active || version !== generation || abort.signal.aborted || !patternScanEnabled) return;
          const batch = pending.slice(i, i + 40);
          const payload = await request("/api/quotes/patterns", { method: "POST", signal: abort.signal,
            body: { codes: batch.map(key => ({ key })), window: patternWindow, adjust, date, ...(cutoff ? { asOf: cutoff } : {}) } });
          if (!active || version !== generation || abort.signal.aborted || !patternScanEnabled) return;
          for (const row of payload.rows || []) {
            patternMap.set(row.key, row);
            patternCache.set(cachePrefix + row.key, row);
            patternLoaded++;
          }
          invalidateResults();
          render();
        }
      } catch (err) {
        if (abort.signal.aborted) return;
        patternError = err?.message || "形态扫描请求失败";
      } finally {
        if (patternController === abort) { patternController = null; patternLoading = false; invalidateResults(); render(); }
      }
    }
    function cancel() { stopPrewarm(); stopPatternScan(); ++generation; controller?.abort(); controller = null; if (timer) { clearTimeout(timer.id); timer.resolve(); timer = null; } cancelJob(jobId); jobId = null; loading = false; analysing = false; }
    function analysisDemand() {
      const sorting = columns.find(col => col.key === prefs().sort.key);
      const needed = [...visibleColumns(), ...(sorting ? [sorting] : []), ...activeFilters().map(({ col }) => col)];
      const selectedMetrics = [...new Set(needed.map(col => col.metric).filter(id => id && metricIds.includes(id)))];
      const fields = ["windows", "streak"].filter(field => needed.some(col => col.category === field));
      if (selectedMetrics.length) fields.push("indicators");
      return { fields, metricIds: selectedMetrics };
    }
    function schedulePrewarm() {
      if (!active || document.visibilityState !== "visible" || loading || analysing || !analysisDone || held || switchError || analysisError || !cutoff || !instruments.length) return;
      const demand = analysisDemand();
      if (!demand.fields.length) return;
      const adjacent = [calendar.findLast(day => day < actualDate), calendar.find(day => day > actualDate)].filter(Boolean);
      if (prewarmDirection > 0) adjacent.reverse();
      if (!adjacent.length) return;
      const context = getAnalysisContext(), version = generation;
      const payload = { codes: instruments.map(stock => ({ key: stock.key })), asOf: cutoff, ...demand,
        adjust: context.adjust, parameters: context.parameters, background: true };
      const key = JSON.stringify([version, adjacent, payload]);
      if (key === prewarmKey) return;
      stopPrewarm(); prewarmKey = key;
      const state = { controller: new AbortController(), jobId: null, timer: null, resolve: null };
      prewarm = state;
      const current = () => prewarm === state && active && version === generation && document.visibilityState === "visible" && !state.controller.signal.aborted;
      state.timer = setTimeout(async () => {
        state.timer = null;
        try {
          for (const day of adjacent) {
            if (!current()) return;
            // Keep creation observable so a late response can always be cancelled.
            const job = await request("/api/quotes/analysis/jobs", { method: "POST", body: { ...payload, date: day } });
            if (!current()) { cancelJob(job.id); return; }
            if (!job.id) return;
            if (job.background !== true) { cancelJob(job.id); return; }
            state.jobId = job.id;
            while (current()) {
              const status = await request(`/api/quotes/analysis/jobs/${job.id}`, { signal: state.controller.signal });
              if (!current()) return;
              if (status.status === "complete") { state.jobId = null; break; }
              if (["failed", "cancelled"].includes(status.status)) { state.jobId = null; return; }
              await new Promise(resolve => { state.resolve = resolve; state.timer = setTimeout(() => { state.timer = null; state.resolve = null; resolve(); }, 400); });
            }
          }
        } catch (_) {
          // Speculative failures never change the foreground table or its errors.
        } finally {
          cancelJob(state.jobId); state.jobId = null;
        }
      }, 1200);
    }
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") schedulePrewarm(); else stopPrewarm(); });
    function mergeQuote(key, row, error) {
      const value = { ...(quotes.get(key) || {}), missing: { ...quotes.get(key)?.missing } };
      // Each response owns its fields; quotes can arrive after analysis has completed.
      for (const col of columns.filter(col => col.category === "basic")) {
        value[col.key] = row?.[col.key] ?? null;
        const reason = row?.missing?.[col.key] || error;
        if (reason) value.missing[col.key] = reason;
        else delete value.missing[col.key];
      }
      value.asOf = row?.asOf; value.date = row?.date; value.error = error || row?.error;
      value.quoteProvisional = !!row?.provisional;
      if (!("analysisProvisional" in value)) value.provisional = row?.provisional ? "暂态／未收盘" : row?.asOf ? "收盘" : null;
      quotes.set(key, value);
    }
    function mergeAnalysis(row, selectedColumns) {
      const value = { ...(quotes.get(row.key) || {}), missing: { ...quotes.get(row.key)?.missing } };
      value.analysisAsOf = row.asOf; value.provisional = row.provisional ? "暂态／未收盘" : row.asOf ? "收盘" : null;
      value.analysisDate = row.date; value.analysisProvisional = !!row.provisional;
      for (const col of selectedColumns) {
        const key = col.key;
        let result, reason;
        if (key.startsWith("w")) { const [n, field] = key.slice(1).split(":"); result = row.windows?.[n]?.[field]; reason = row.missing?.[`window:${n}:${field}`] || row.missing?.["window:" + n] || row.missing?.windows; }
        else if (key.startsWith("streak:")) {
          const field = key.slice(7), previous = field.startsWith("prev:"), part = previous ? field.slice(5) : field;
          result = (previous ? row.streakPrev : row.streak)?.[part];
          if (part === "flatContinuation" && result != null) result = result ? "平盘延续" : "否";
          reason = row.missing?.[key] || row.missing?.[previous ? "streak:prev" : "streak"];
        }
        else if (col.metric) {
          const metric = row.indicators?.[col.metric], field = key.slice(("i:" + col.metric + ":").length);
          if (field.startsWith("v:")) result = metric?.values?.[field.slice(2)];
          else if (field.startsWith("e:")) { const [, event, part] = field.split(":"); result = metric?.events?.[event]?.[part]; if (part === "active" && result != null) result = result ? "是" : "否"; reason = metric?.events?.[event]?.reason; }
          else result = field === "state" ? metric?.stateApplicable === false ? "不适用" : stateLabels[metric?.state] : metric?.[field];
          reason = reason || metric?.reason || metric?.rangeReason || row.missing?.["indicator:" + col.metric] || row.missing?.indicators;
        } else continue;
        value[key] = result ?? null;
        if (reason) value.missing[key] = reason;
        else delete value.missing[key];
      }
      quotes.set(row.key, value);
    }
    async function analyse(version, signal, asOf) {
      const current = () => active && version === generation && !signal.aborted;
      if (!current() || analysing) return;
      const demand = analysisDemand();
      const wantedMetrics = demand.metricIds.filter(id => !completedMetrics.has(id) && !failedMetrics.has(id));
      const fields = demand.fields.filter(field => field !== "indicators" && !completedFields.has(field) && !failedFields.has(field));
      if (wantedMetrics.length) fields.push("indicators");
      if (!fields.length || !instruments.length) { const changed = !analysisDone || (!loading && Boolean(held)); analysisDone = true; if (!loading && held) { held = null; switchError = ""; invalidateResults(); } if (changed) render(); schedulePrewarm(); return; }
      stopPrewarm();
      const selectedColumns = columns.filter(col => fields.includes(col.category) && (!col.metric || wantedMetrics.includes(col.metric)));
      analysing = true; analysisDone = false; analysed = 0; render();
      try {
        const context = getAnalysisContext();
        const job = await request("/api/quotes/analysis/jobs", { method: "POST", body: { codes: instruments.map(stock => ({ key: stock.key })), date, asOf,
          fields, metricIds: fields.includes("indicators") ? wantedMetrics : [], adjust: context.adjust, parameters: context.parameters } });
        if (!current()) { cancelJob(job.id); return; }
        if (!job.id) throw new Error("分析服务响应无效，请重启本机服务。");
        jobId = job.id;
        let offset = 0, renderedAt = 0;
        while (current()) {
          const status = await request(`/api/quotes/analysis/jobs/${job.id}/results?offset=${offset}&limit=1000`, { signal });
          if (!current()) return;
          for (const row of status.rows || []) mergeAnalysis(row, selectedColumns);
          offset += (status.rows || []).length; analysed = offset; useActualDate(status.date); invalidateResults();
          if (["failed", "cancelled"].includes(status.status)) throw new Error(status.error || "分析已取消");
          if (status.status === "complete" && offset >= status.total) {
            for (const field of fields.filter(field => field !== "indicators")) completedFields.add(field);
            for (const id of wantedMetrics) completedMetrics.add(id);
            analysisDone = true; analysing = false; jobId = null;
            if (!loading && held) { held = null; switchError = ""; }
            invalidateResults(); render();
            // The user may have revealed more fields while this job was running.
            await analyse(version, signal, asOf); return;
          }
          if ((status.rows || []).length && Date.now() - renderedAt >= 400) { render(); renderedAt = Date.now(); }
          if (offset < status.completed) continue;
          await new Promise(resolve => { timer = { id: setTimeout(() => { timer = null; resolve(); }, 180), resolve }; });
        }
      } catch (error) {
        if (!current()) return;
        cancelJob(jobId);
        analysisDone = true; analysing = false; analysisError = error.message; jobId = null;
        if (!loading && held) { held = null; switchError = ""; }
        for (const field of fields.filter(field => field !== "indicators")) failedFields.add(field);
        for (const id of wantedMetrics) failedMetrics.add(id);
        for (const stock of instruments) {
          const row = quotes.get(stock.key) || { missing: {} };
          for (const col of columns.filter(col => fields.includes(col.category) && (!col.metric || wantedMetrics.includes(col.metric)))) {
            row[col.key] = null; row.missing[col.key] = error.message;
          }
          quotes.set(stock.key, row);
        }
        invalidateResults(); render(); await analyse(version, signal, asOf);
      }
    }
    function holdVisible(caption) {
      const base = held || { quotes, loaded, analysed, analysisDone, analysisError, actualDate, cutoff, completedFields, completedMetrics, failedFields, failedMetrics, summaryCache, timeContext };
      if (!base.quotes.size) { held = null; return; }
      held = { quotes: new Map(base.quotes), loaded: base.loaded, analysed: base.analysed, analysisDone: base.analysisDone, analysisError: base.analysisError,
        actualDate: base.actualDate, cutoff: base.cutoff, completedFields: new Set(base.completedFields), completedMetrics: new Set(base.completedMetrics),
        failedFields: new Set(base.failedFields), failedMetrics: new Set(base.failedMetrics), summaryCache: base.summaryCache, timeContext: base.timeContext, caption };
    }
    async function load(refresh = false, revealSelected = false, retainedCaption = null) {
      cancel(); const version = generation; controller = new AbortController(); const { signal } = controller;
      if (refresh) patternCache.clear();
      buildColumns(); renderTools(); switchError = "";
      if (retainedCaption != null) holdVisible(retainedCaption); else held = null;
      quotes = new Map(); summaryCache = new Map(); timeContext = null; cutoff = null;
      completedFields = new Set(); completedMetrics = new Set(); failedFields = new Set(); failedMetrics = new Set(); cohortCache = null; orderedCache = null; loading = true;
      loaded = 0; analysed = 0; analysisDone = false; analysisError = ""; actualDate = null; render();
      let asOf;
      try {
        const result = await request("/api/quotes/calendar", { signal });
        if (!active || version !== generation) return;
        if (!Array.isArray(result.dates) || typeof result.asOf !== "string" || !Number.isFinite(Date.parse(result.asOf))) throw new Error("本地日历响应无效，请重启行情服务。");
        calendar = result.dates || []; asOf = result.asOf; cutoff = asOf; calendarDate = asOf.slice(0, 10);
        actualDate = date === "latest" ? calendar.at(-1) || calendarDate : calendar.filter(day => day <= date).at(-1) || date;
        timeContext = null;
      } catch (error) {
        if (signal.aborted || version !== generation) return;
        if (held) { loading = false; switchError = "无法取得统一日历与截至时刻：" + error.message; render(); return; }
        analysisDone = true; loading = false; analysisError = "无法取得统一日历与截至时刻：" + error.message;
        failedFields = new Set(["windows", "streak"]); failedMetrics = new Set(registry.map(metric => metric.id));
        for (const stock of instruments) quotes.set(stock.key, { missing: {}, error: analysisError, analysisError });
        loaded = instruments.length; invalidateResults(); render(); return;
      }
      const batches = Array.from({ length: Math.ceil(instruments.length / 300) }, (_, i) => instruments.slice(i * 300, (i + 1) * 300));
      let next = 0;
      async function worker() {
        while (next < batches.length && active && version === generation) {
          const batch = batches[next++];
          try {
            const result = await request("/api/quotes/query", { method: "POST", body: { codes: batch.map(stock => ({ key: stock.key })), refresh, date, ...(asOf ? { asOf } : {}) }, signal });
            if (!active || version !== generation) return;
            useActualDate(result.date);
            const returned = new Map((result.rows || []).map(row => [row.key, row]));
            for (const stock of batch) {
              const row = returned.get(stock.key);
              if (date === "latest" && row) useActualDate(row.date || row.asOf?.slice(0, 10));
              mergeQuote(stock.key, row, row ? null : "报价响应缺少该对象，请刷新。 ");
            }
          } catch (error) {
            if (signal.aborted || !active || version !== generation) return;
            for (const stock of batch) mergeQuote(stock.key, null, error.message);
          }
          loaded += batch.length; invalidateResults(); render(); onProgress();
        }
      }
      await Promise.all([worker(), worker(), analyse(version, signal, asOf)]);
      if (!active || version !== generation) return;
      loading = false; held = null; switchError = ""; cohortCache = null; orderedCache = null;
      // Columns may have changed after fast analysis finished while quotes were still pending.
      await analyse(version, signal, asOf);
      if (!active || version !== generation) return;
      if (revealSelected) { page = Math.floor(Math.max(0, ordered().findIndex(stock => stock.key === selectedKey)) / 100); }
      render();
      if (patternScanEnabled) void runPatternScan();
      schedulePrewarm();
    }
    function syncScope() {
      if (!active) return;
      const scope = getScope(), next = JSON.stringify([scope.label, scope.stocks.map(stock => [stock.key, stock.name, stock.code]), getAnalysisContext()]);
      if (signature === next) { render(); return; }
      const initial = signature === null; signature = next; instruments = scope.stocks; page = 0;
      const validKeys = new Set(instruments.map(stock => stock.key));
      for (const key of [...checkedKeys]) if (!validKeys.has(key)) checkedKeys.delete(key);
      if (!instruments.some(stock => stock.key === selectedKey)) selectedKey = instruments[0]?.key || null;
      if (initial) page = Math.floor(Math.max(0, instruments.findIndex(stock => stock.key === selectedKey)) / 100);
      load(false, initial); onSelect(selectedKey); onSave();
    }
    function updateColumns() {
      stopPrewarm();
      buildColumns(); renderTools(); render();
      resumeData();
    }
    function resumeData() {
      if (!active || loading || analysing) return;
      if (!cutoff || loaded < instruments.length) { load(); return; }
      if (!controller || controller.signal.aborted) controller = new AbortController();
      analyse(generation, controller.signal, cutoff);
    }
    function setDate(value) {
      const next = value || "latest";
      if (next === date) return;
      const caption = dateCaption();
      prewarmDirection = next === "latest" || next > (actualDate || date) ? 1 : -1;
      date = next; page = 0; onSave();
      if (active) load(false, false, caption);
    }
    function stepDate(delta) {
      if (!calendar.length) return;
      if (date === "latest") {
        if (delta < 0) setDate(calendar.filter(day => day < calendarDate).at(-1) || calendar[0]);
        return;
      }
      const index = calendar.findLastIndex(day => day <= (actualDate || date)), next = index + delta;
      if (next >= calendar.length) { if (date !== "latest") setDate("latest"); return; }
      if (next >= 0) setDate(calendar[next]);
    }
    function moveColumn(key, target) {
      if (!target || key === target || key === "patternDiag" || target === "patternDiag" || fixed.includes(key) !== fixed.includes(target)) return;
      const baseOrder = headerLayout() === "custom"
        ? [...new Set([...(prefs().order || []), ...available().map(col => col.key)])]
        : columnOrder();
      const from = baseOrder.indexOf(key), to = baseOrder.indexOf(target);
      if (from < 0 || to < 0) return;
      prefs().headerLayout = "custom";
      baseOrder.splice(from, 1); baseOrder.splice(to, 0, key); prefs().order = baseOrder; render(); onSave();
      [...root.querySelectorAll("[data-quote-sort]")].find(node => node.dataset.quoteSort === key)?.focus();
    }
    root.addEventListener("click", event => {
      if (event.target.closest("[data-quote-check]")) return;
      const openBtn = event.target.closest("[data-quote-open]");
      if (openBtn) { onOpen(openBtn.dataset.quoteOpen); return; }
      const presetBtn = event.target.closest("[data-screener-preset]");
      if (presetBtn) {
        const preset = presetBtn.dataset.screenerPreset;
        if (preset === "patterns") {
          patternScanEnabled = true; patternFilter = "all"; invalidateResults();
          const switched = getCategory?.() !== "all";
          if (switched) onScopePreset?.("all");
          updateColumns();
          if (!loading) void runPatternScan();
        } else {
          patternScanEnabled = false; patternFilter = "all"; patternError = ""; stopPatternScan(); invalidateResults();
          if (preset === "technical") {
            view = "indicators"; onSave();
            if (getCategory?.() !== "all") onScopePreset?.("all"); else updateColumns();
          } else {
            if (preset === "all" && view === "indicators") { view = "all"; onSave(); }
            const switched = getCategory?.() !== preset;
            onScopePreset?.(preset);
            if (!switched) updateColumns();
          }
        }
        return;
      }
      if (event.target.closest("[data-quote-pattern-toggle]")) {
        patternScanEnabled = !patternScanEnabled;
        if (!patternScanEnabled) { patternFilter = "all"; patternError = ""; stopPatternScan(); }
        invalidateResults();
        updateColumns();
        if (patternScanEnabled && !loading) void runPatternScan();
        return;
      }
      const pFilterBtn = event.target.closest("[data-pattern-filter]");
      if (pFilterBtn) {
        patternFilter = pFilterBtn.dataset.patternFilter;
        page = 0; invalidateResults(); render();
        return;
      }
      if (event.target.closest("[data-screener-send-comparison]")) { onSendComparison?.([...checkedKeys]); return; }
      if (event.target.closest("[data-screener-add-basket]")) { onAddBasket?.([...checkedKeys]); renderScreenerChrome(); return; }
      if (event.target.closest("[data-screener-add-favorites]")) { onAddFavorites?.([...checkedKeys]); renderScreenerChrome(); return; }
      if (event.target.closest("[data-screener-clear-selection]")) { checkedKeys.clear(); render(); return; }
      const filterButton = event.target.closest("[data-quote-filter-open]");
      if (filterButton) { openFilter(filterButton.dataset.quoteFilterOpen); return; }
      const remove = event.target.closest("[data-quote-filter-remove]");
      if (remove) { const { [remove.dataset.quoteFilterRemove]: ignored, ...remaining } = filters; filters = remaining; filterChanged(); return; }
      const button = event.target.closest("[data-quote-sort]");
      if (button) { if (suppressSort) { suppressSort = false; return; } const key = button.dataset.quoteSort, value = prefs(); value.sort = { key, direction: value.sort.key === key ? -value.sort.direction : 1 }; page = 0; render(); onSave(); return; }
      const row = event.target.closest("[data-quote-key]"); if (row) { select(row.dataset.quoteKey, { reveal: false }); focus(); }
    });
    root.addEventListener("dblclick", event => { const row = event.target.closest("[data-quote-key]"); if (row) onOpen(row.dataset.quoteKey); });
    root.addEventListener("dragstart", event => { if (event.target.closest("[data-quote-filter-open]")) { event.preventDefault(); return; } dragKey = event.target.closest("[data-quote-column]")?.dataset.quoteColumn; if (dragKey === "patternDiag") { dragKey = null; event.preventDefault(); return; } if (dragKey) { suppressSort = true; event.dataTransfer?.setData("text/plain", dragKey); } });
    root.addEventListener("dragover", event => { const key = event.target.closest("[data-quote-column]")?.dataset.quoteColumn; if (key && dragKey && key !== "patternDiag" && dragKey !== "patternDiag" && fixed.includes(key) === fixed.includes(dragKey)) event.preventDefault(); });
    root.addEventListener("drop", event => { const key = event.target.closest("[data-quote-column]")?.dataset.quoteColumn; if (key && dragKey) { event.preventDefault(); moveColumn(dragKey, key); } dragKey = null; });
    root.addEventListener("dragend", () => { dragKey = null; setTimeout(() => { suppressSort = false; }, 0); });
    root.addEventListener("keydown", event => { const key = event.target.closest("[data-quote-sort]")?.dataset.quoteSort; if (key && key !== "patternDiag" && event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); event.stopPropagation(); const order = visibleColumns().filter(col => col.key !== "patternDiag").map(col => col.key); moveColumn(key, order[order.indexOf(key) + (event.key === "ArrowLeft" ? -1 : 1)]); } });
    root.addEventListener("change", event => {
      if (event.target.matches("[data-quote-check]")) {
        const key = event.target.dataset.quoteCheck;
        if (event.target.checked) checkedKeys.add(key); else checkedKeys.delete(key);
        renderScreenerChrome();
      }
      if (event.target.matches("[data-quote-metric]")) { metricIds = event.target.checked ? [...new Set([...metricIds, event.target.dataset.quoteMetric])] : metricIds.filter(id => id !== event.target.dataset.quoteMetric); pruneFilters(); onSave(); updateColumns(); }
      if (event.target.matches("[data-quote-visible]")) { const value = prefs(), shown = new Set(visibleColumns().map(col => col.key)); if (event.target.checked) shown.add(event.target.dataset.quoteVisible); else shown.delete(event.target.dataset.quoteVisible); value.shown = [...shown]; onSave(); updateColumns(); }
    });
    $("[data-quote-date]").addEventListener("change", event => setDate(event.target.value));
    for (const button of root.querySelectorAll("[data-quote-day]")) button.addEventListener("click", () => stepDate(Number(button.dataset.quoteDay)));
    $("[data-quote-latest]").addEventListener("click", () => setDate("latest"));
    $("[data-quote-adjust]").addEventListener("change", event => { onAdjustment(event.target.value); signature = null; syncScope(); });
    $("[data-quote-view]").addEventListener("change", event => { view = event.target.value; page = 0; onSave(); updateColumns(); });
    for (const button of root.querySelectorAll("[data-quote-view-choice]")) button.addEventListener("click", () => {
      const next = button.dataset.quoteViewChoice; if (next === view) return;
      const select = $("[data-quote-view]"); select.value = next; select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    $("[data-quote-header-order]").addEventListener("click", event => {
      const layout = event.target.closest("[data-quote-header-layout]")?.dataset.quoteHeaderLayout;
      if (!layout || layout === headerLayout()) return;
      if (layout === "custom" && !prefs().order) prefs().order = columnOrder();
      prefs().headerLayout = layout;
      page = 0; onSave(); updateColumns();
    });
    const toggleQuotePanel = (buttonName, panel) => {
      const button = $(buttonName), node = $(panel), show = node.hidden;
      node.hidden = !show; button.setAttribute("aria-expanded", String(show));
    };
    $("[data-quote-columns-toggle]").addEventListener("click", () => toggleQuotePanel("[data-quote-columns-toggle]", "#quote-columns-panel"));
    $("[data-quote-metrics-toggle]").addEventListener("click", () => toggleQuotePanel("[data-quote-metrics-toggle]", "#quote-metrics-panel"));
    $("[data-quote-note-toggle]").addEventListener("click", () => toggleQuotePanel("[data-quote-note-toggle]", "#quote-note"));
    $("[data-quote-summary-toggle]").addEventListener("click", () => { showColumnSummary = !showColumnSummary; render(); });
    if (typeof window.matchMedia === "function") {
      const media = window.matchMedia("(max-width: 760px)");
      const onNarrow = () => { if (active) render(); };
      if (media.addEventListener) media.addEventListener("change", onNarrow); else media.addListener?.(onNarrow);
    }
    $("[data-quote-metric-search]").addEventListener("input", renderTools);
    $("[data-quote-filter-add]").addEventListener("click", () => openFilter());
    $("[data-quote-filter-close]").addEventListener("click", closeFilter);
    $("[data-quote-filter-field]").addEventListener("change", renderFilterEditor);
    $("[data-quote-filter-op]").addEventListener("change", updateFilterComparison);
    $("[data-quote-filter-form]").addEventListener("submit", applyFilter);
    $("[data-quote-filter-clear]").addEventListener("click", () => { filters = {}; filterChanged(); });
    $("[data-quote-filter-remove-current]").addEventListener("click", () => {
      const { [$("[data-quote-filter-field]").value]: ignored, ...remaining } = filters; filters = remaining; closeFilter(); filterChanged();
    });
    $("[data-quote-metric-all]").addEventListener("click", () => { metricIds = registry.map(metric => metric.id); onSave(); updateColumns(); });
    $("[data-quote-metric-none]").addEventListener("click", () => { metricIds = []; pruneFilters(); onSave(); updateColumns(); });
    $("[data-quote-reset-columns]").addEventListener("click", () => { preferences[view] = {}; onSave(); updateColumns(); });
    $("[data-quote-refresh]").addEventListener("click", () => load(true, true)); $("[data-quote-manage]").addEventListener("click", onManage);
    $("[data-quote-group]").addEventListener("change", event => onGroup(Number(event.target.value)));
    $("[data-quote-order]").addEventListener("click", () => { prefs().sort = { key: "order", direction: 1 }; page = 0; render(); onSave(); });
    $("[data-quote-prev]").addEventListener("click", () => { page--; render(); }); $("[data-quote-next]").addEventListener("click", () => { page++; render(); });
    return { syncScope, select, focus, stepDate, latest: () => setDate("latest"), getDate: () => date === "latest" ? null : actualDate || date,
      refresh: () => load(true, true), getSelected: () => cohort().pending ? null : selectedKey, getQuote: key => shownQuotes().get(key),
      capture: () => ({ selectedKey, sort: active ? prefs().sort : preferences[view]?.sort || saved?.sort || { key: "order", direction: 1 }, date, view, metricIds, views: preferences, filters }),
      activate(value) { active = value; if (value) { syncScope(); resumeData(); } else cancel(); },
      step(delta) { const rows = ordered(), index = rows.findIndex(row => row.key === selectedKey), row = rows[Math.max(0, Math.min(rows.length - 1, index + delta))]; if (row) select(row.key); }
    };
  };
})();
