"use strict";
(() => {
  const views = { all: "全部", basic: "基础报价", windows: "区间涨跌／振幅", streak: "连涨连跌", indicators: "指标情况", custom: "自定义" };
  const fixed = ["order", "code", "name"], widths = { order: 48, code: 106, name: 120 }, stateLabels = { bull: "多头", bear: "空头", neutral: "中性" };
  window.createQuoteTable = ({ root, request, getScope, getGroups, getMembership, onGroup, onSelect, onProgress, onOpen, onManage, onSave, escapeHTML, saved,
    getAnalysisContext = () => ({ adjust: "qfq", parameters: {} }), onAdjustment = () => {} }) => {
    let active = false, signature = null, generation = 0, controller = null, jobId = null, timer = null;
    let instruments = [], quotes = new Map(), loaded = 0, analysed = 0, analysisDone = false, analysisError = "", calendar = [], calendarDate = null, actualDate = null;
    let page = 0, selectedKey = typeof saved?.selectedKey === "string" ? saved.selectedKey : null;
    let date = typeof saved?.date === "string" ? saved.date : "latest", view = Object.hasOwn(views, saved?.view) ? saved.view : "all";
    let metricIds = Array.isArray(saved?.metricIds) ? saved.metricIds.filter(id => typeof id === "string") : ["macd"];
    let preferences = saved?.views && typeof saved.views === "object" ? saved.views : {};
    let registry = [], columns = [], dragKey = null, suppressSort = false;
    let summaryCache = new Map(), timeContext = null, cutoff = null;
    let filters = saved?.filters && typeof saved.filters === "object" && !Array.isArray(saved.filters) ? saved.filters : {};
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
      columns = [["order", "序号"], ["code", "代码"], ["name", "名称"], ["latest", "最新价"], ["changePct", "涨跌幅"], ["amplitude", "当日振幅"], ["change", "涨跌额"],
        ["previousClose", "昨收"], ["open", "今开"], ["high", "最高"], ["low", "最低"], ["volume", "成交量（股）"], ["amount", "成交额（元）"], ["asOf", "截至时间"]]
        .map(([key, label], i) => define(key, label, i < 3 ? "fixed" : "basic", i >= 3 && key !== "asOf", ["changePct", "amplitude"].includes(key)));
      for (const n of [3, 7, 13, 23, 37]) for (const [field, label] of [["changePct", "涨跌幅"], ["amplitude", "振幅"]]) columns.push(define(`w${n}:${field}`, `${n}日${label}`, "windows", true, true));
      for (const [key, label, numeric, percent] of [["direction", "方向"], ["days", "天数", true], ["start", "开始"], ["end", "结束"],
        ["changePct", "累计涨跌幅", true, true], ["amplitude", "振幅", true, true], ["flatContinuation", "平盘延续"]]) columns.push({
          ...define("streak:" + key, "连涨跌·" + label, "streak", numeric, percent), ...(key === "direction" ? { filterType: "choice", choices: ["连涨", "连跌"] } : {}) });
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
    function available() { return columns.filter(col => !col.metric || metricIds.includes(col.metric)); }
    function preset() { return available().filter(col => col.category === "fixed" || view === "all" || view === "custom" || col.category === view || col.category === "analysis" && view !== "basic").map(col => col.key); }
    function prefs() {
      if (!preferences[view] || typeof preferences[view] !== "object" || Array.isArray(preferences[view])) preferences[view] = {};
      const value = preferences[view];
      if (value.order && !Array.isArray(value.order)) delete value.order;
      if (value.shown && !Array.isArray(value.shown)) delete value.shown;
      if (!value.sort || ![1, -1].includes(value.sort.direction) || columns.length && !available().some(col => col.key === value.sort.key)) value.sort = { key: "order", direction: 1 };
      return value;
    }
    function visibleColumns() {
      const value = prefs(), allowed = new Set(available().map(col => col.key)), shown = new Set(value.shown || preset());
      const order = [...new Set([...(value.order || []), ...available().map(col => col.key)])].filter(key => allowed.has(key));
      return [true, false].flatMap(isFixed => order.filter(key => fixed.includes(key) === isFixed && (isFixed || shown.has(key)))).map(key => columns.find(col => col.key === key));
    }
    root.innerHTML = `<header class="quotes-heading"><div><h2>股票列表 <kbd>F6</kbd></h2><p class="section-note"><span data-quote-selection></span> <span class="stock-list-membership" data-quote-membership></span></p></div><div class="quotes-actions"><label>自选组 <select data-quote-group aria-label="报价自选组"></select></label><button type="button" class="btn" data-quote-refresh>刷新报价</button><button type="button" class="btn" data-quote-manage>管理名单</button></div></header>
      <div class="quotes-controls"><label>统计日期 <input type="date" data-quote-date aria-label="统计日期"></label><button type="button" class="btn" data-quote-day="-1" title="上一交易日 [">前一交易日</button><button type="button" class="btn" data-quote-day="1" title="下一交易日 ]">后一交易日</button><button type="button" class="btn" data-quote-latest title="Home">回到最新</button><span data-quote-date-label></span>
      <label>统计复权 <select data-quote-adjust aria-label="统计复权"><option value="qfq">前复权</option><option value="hfq">后复权</option><option value="none">不复权</option></select></label><label>视图 <select data-quote-view aria-label="报价视图">${Object.entries(views).map(([key, name]) => `<option value="${key}">${name}</option>`).join("")}</select></label></div>
      <div class="quotes-tools"><details data-quote-indicators><summary>选择指标</summary><input type="search" data-quote-metric-search aria-label="搜索技术指标" placeholder="搜索技术指标"><button type="button" class="btn" data-quote-metric-all>全选指标</button><button type="button" class="btn" data-quote-metric-none>清空指标</button><div data-quote-metrics></div></details>
      <details><summary>列显隐与顺序</summary><p class="section-note">拖拽表头调整；聚焦表头按 Alt+←/→ 移动。序号、代码、名称在固定区内调序，其余列在数据区调序。</p><button type="button" class="btn" data-quote-reset-columns>恢复本视图默认列</button><div data-quote-columns></div></details></div>
      <div class="quotes-filter-bar"><button type="button" class="btn" data-quote-filter-add aria-haspopup="dialog">列值筛选</button><span data-quote-filter-status role="status"></span><button type="button" class="text-button" data-quote-filter-clear hidden>清除全部筛选</button><div class="quotes-filter-chips" data-quote-filter-chips></div></div>
      <p class="section-note quotes-note">仅读取本地行情与因子。原始报价保留既有口径；统计跟随图表复权及日线参数。窗口包含目标日，以首日前收为基准，不补齐缺样本；平盘不计连涨跌天数且不打断方向。顶部平均值／中位值汇总搜索、筛选后的全部分页，仅纳入目标交易日有效值，零值参与；悬停查看样本数。最新可含盘中暂态。缺失值悬停查看原因。</p>
      <div class="quotes-status"><p data-quote-status role="status" aria-live="polite"></p><button type="button" class="text-button" data-quote-order>恢复名单顺序</button></div>
      <div class="quotes-scroll" tabindex="0" aria-label="股票报价表；上下键选股，Enter打开行情，Esc返回"><table class="quotes-table"><thead><tr data-quote-headers></tr><tr data-quote-summary="mean" aria-label="平均值"></tr><tr data-quote-summary="median" aria-label="中位值"></tr></thead><tbody></tbody></table></div>
      <footer class="quotes-pagination"><button type="button" class="btn" data-quote-prev>上一页</button><span data-quote-page></span><button type="button" class="btn" data-quote-next>下一页</button><span class="section-note">每页100项 · [ / ] 日期 · Home 最新 · 双击 / Enter 行情 · Ins 加入名单 · Esc 返回</span></footer>
      <dialog class="quotes-filter-dialog" data-quote-filter-dialog aria-labelledby="quote-filter-title"><form data-quote-filter-form novalidate><div class="section-heading"><h3 id="quote-filter-title">列值筛选</h3><button type="button" class="btn" data-quote-filter-close>关闭</button></div><p class="section-note">按完整名单筛选，多个列条件须同时满足；同列勾选的状态满足任意一项即可。隐藏列的条件仍生效。</p>
      <label class="quotes-filter-field">筛选列<select data-quote-filter-field aria-label="筛选列"></select></label>
      <div data-quote-filter-number><label class="quotes-filter-field">比较方式<select data-quote-filter-op aria-label="筛选比较方式">${Object.entries(comparisons).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label><div class="quotes-filter-bounds"><label class="quotes-filter-field"><span data-quote-filter-value-label>数值</span><input type="number" step="any" data-quote-filter-value aria-label="筛选数值"></label><label class="quotes-filter-field" data-quote-filter-upper-label hidden>上限<input type="number" step="any" data-quote-filter-upper aria-label="筛选上限"></label></div></div>
      <fieldset data-quote-filter-choices hidden><legend>选择状态</legend><div data-quote-filter-choice-list></div></fieldset><p class="section-note" data-quote-filter-unit></p><p class="quotes-filter-error" data-quote-filter-error role="alert"></p><div class="quotes-filter-actions"><button type="submit" class="btn">应用筛选</button><button type="button" class="btn" data-quote-filter-remove-current>清除此列筛选</button></div></form></dialog>`;
    function ready(col) { return !instruments.length || (col.category === "basic" ? loaded >= instruments.length : col.category === "fixed" || (col.metric ? completedMetrics.has(col.metric) : completedFields.has(col.category))); }
    function failed(col) { return col.metric ? failedMetrics.has(col.metric) : failedFields.has(col.category); }
    function invalidateResults() { cohortCache = null; orderedCache = null; summaryCache.clear(); timeContext = null; }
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
      const stocks = pending ? [] : !rules.length ? instruments : instruments.filter(stock => rules.every(({ col, rule }) => {
        const row = quotes.get(stock.key), value = row?.[col.key];
        if (failed(col) || !row || !onTargetDate(row, col.basis)) return false;
        if (col.filterType === "choice") return rule.values.includes(value);
        if (typeof value !== "number" || !Number.isFinite(value)) return false;
        return rule.op === "gte" ? value >= rule.value : rule.op === "gt" ? value > rule.value : rule.op === "lte" ? value <= rule.value
          : rule.op === "lt" ? value < rule.value : rule.op === "eq" ? value === rule.value : value >= rule.value && value <= rule.upper;
      }));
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
      return !!actualDate && (day || asOf?.slice(0, 10)) === actualDate && (!asOf || asOf.slice(0, 10) === actualDate);
    }
    function dataTimeContext() {
      if (timeContext) return timeContext;
      let first = null, last = null, provisional = false;
      for (const stock of cohort().stocks) for (const basis of ["quote", "analysis"]) {
        const row = quotes.get(stock.key);
        if (!row) continue;
        const asOf = basis === "quote" ? row.asOf : row.analysisAsOf;
        if (!asOf || !onTargetDate(row, basis)) continue;
        if (!first || asOf < first) first = asOf;
        if (!last || asOf > last) last = asOf;
        provisional ||= basis === "quote" ? row.quoteProvisional : row.analysisProvisional;
      }
      return timeContext = { first, last, provisional };
    }
    function aggregate(col) {
      if (cohort().pending || !ready(col) && !failed(col)) return { pending: true };
      const key = actualDate + ":" + col.key;
      if (summaryCache.has(key)) return summaryCache.get(key);
      const samples = [];
      if (ready(col)) {
        for (const stock of cohort().stocks) {
          const row = quotes.get(stock.key), value = row?.[col.key];
          if (row && onTargetDate(row, col.basis) && typeof value === "number" && Number.isFinite(value)) samples.push(value);
        }
      }
      samples.sort((a, b) => a - b);
      const count = samples.length, middle = Math.floor(count / 2);
      // Scale each term before summing so finite inputs cannot overflow the mean.
      const result = { count, mean: count ? samples.reduce((sum, value) => sum + value / count, 0) : null,
        median: count ? count % 2 ? samples[middle] : samples[middle - 1] / 2 + samples[middle] / 2 : null };
      summaryCache.set(key, result);
      return result;
    }
    function renderSummary(cols, fixedStyle) {
      const group = cohort(), total = group.pending ? "待确定" : group.stocks.length;
      const times = dataTimeContext(), context = `实际交易日 ${actualDate || "待确定"}；数据截至 ${times.first || "—"}${times.last && times.last !== times.first ? " 至 " + times.last : ""}；${times.provisional ? "暂态／未收盘" : "收盘数据"}；统一截至 ${cutoff || "待确定"}`;
      for (const [stat, label] of [["mean", "平均值"], ["median", "中位值"]]) {
        $(`[data-quote-summary="${stat}"]`).innerHTML = cols.map(col => {
          const style = fixedStyle.get(col.key)?.replace("z-index:2", "z-index:4") || "";
          if (!col.aggregate) return `<${col.key === "name" ? 'th scope="row"' : "td"} data-quote-summary-field="${escapeHTML(col.key)}" style="${style}">${col.key === "name" ? label : ""}</${col.key === "name" ? "th" : "td"}>`;
          const result = aggregate(col), value = result[stat];
          const title = `${col.label}·${label}；${result.pending ? "全名单数据加载中；有效样本数待确定" : "有效样本 " + result.count}／名单总数 ${total}；${context}${failed(col) && analysisError ? "；分析失败：" + analysisError : ""}`;
          const sign = col.signed && value > 0 ? "up" : col.signed && value < 0 ? "down" : "";
          return `<td data-quote-summary-field="${escapeHTML(col.key)}" data-valid-count="${result.count ?? ""}" data-total-count="${group.pending ? "" : total}" class="${sign}" title="${escapeHTML(title)}">${result.pending ? "计算中" : value == null ? "—" : value.toFixed(2) + "%"}</td>`;
        }).join("");
      }
    }
    function ordered() {
      const sort = prefs().sort, key = sort.key + ":" + sort.direction;
      if (orderedCache?.key === key) return orderedCache.rows;
      const group = cohort(), rows = instruments.flatMap((stock, order) => group.keys.has(stock.key) ? [{ ...stock, ...quotes.get(stock.key), order }] : []);
      orderedCache = { key, rows };
      if (sort.key === "order") return sort.direction === 1 ? rows : rows.reverse();
      const col = columns.find(col => col.key === sort.key);
      if (col?.numeric && !ready(col)) return rows;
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
      $("[data-quote-columns]").innerHTML = available().map(col => `<label><input type="checkbox" data-quote-visible="${escapeHTML(col.key)}" ${shown.has(col.key) ? "checked" : ""} ${fixed.includes(col.key) ? "disabled" : ""}>${escapeHTML(col.label)}</label>`).join("");
    }
    function filterDescription(col, rule) {
      const unit = col.percent ? "%" : col.days ? "天" : "";
      return col.label + (col.filterType === "choice" ? "：" + rule.values.join("／") : rule.op === "between"
        ? `：${rule.value}${unit}～${rule.upper}${unit}` : ` ${comparisonSigns[rule.op]} ${rule.value}${unit}`);
    }
    function renderFilterStatus(group) {
      $("[data-quote-filter-status]").textContent = !group.rules.length ? "按涨跌幅、多空状态、天数等列筛选" : group.pending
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
      $("[data-quote-filter-unit]").textContent = col.filterType === "choice" ? "缺失或不适用的状态不参与匹配。" : col.days ? "天数须为非负整数，零天可以参与筛选。" : col.percent ? "按未舍入的百分比筛选，填写 3 表示 3%；允许负数和零。" : "按未舍入的列数值筛选，缺失值不参与匹配。";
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
    function render() {
      const rows = ordered(), pages = Math.max(1, Math.ceil(rows.length / 100)), cols = visibleColumns(), sort = prefs().sort;
      const group = cohort();
      if (!group.pending && !group.keys.has(selectedKey) && (group.rules.length || selectedKey == null)) {
        const nextKey = rows[0]?.key || null;
        if (nextKey !== selectedKey) { selectedKey = nextKey; onSelect(selectedKey); onSave(); }
      }
      page = Math.max(0, Math.min(page, pages - 1));
      let left = 0;
      const fixedStyle = new Map(cols.filter(col => fixed.includes(col.key)).map(col => {
        const style = `position:sticky;left:${left}px;width:${widths[col.key]}px;min-width:${widths[col.key]}px;max-width:${widths[col.key]}px;z-index:2;`;
        left += widths[col.key]; return [col.key, style];
      }));
      $("[data-quote-headers]").innerHTML = cols.map(col => `<th scope="col" draggable="true" data-quote-column="${escapeHTML(col.key)}" style="${fixedStyle.get(col.key)?.replace("z-index:2", "z-index:5") || ""}" aria-sort="${sort.key === col.key ? sort.direction === 1 ? "ascending" : "descending" : "none"}"><div class="quotes-column-heading"><button type="button" data-quote-sort="${escapeHTML(col.key)}" ${col.numeric && !ready(col) ? "disabled" : ""}>${escapeHTML(col.label)}</button>${col.filterType ? `<button type="button" class="quote-filter-trigger" data-quote-filter-open="${escapeHTML(col.key)}" aria-label="筛选${escapeHTML(col.label)}" aria-haspopup="dialog" aria-pressed="${validRule(col, filters[col.key])}" title="筛选${escapeHTML(col.label)}">筛</button>` : ""}</div></th>`).join("");
      renderSummary(cols, fixedStyle);
      $("tbody").innerHTML = rows.slice(page * 100, page * 100 + 100).map(row => `<tr data-quote-key="${escapeHTML(row.key)}" aria-selected="${row.key === selectedKey}">${cols.map(col => {
        const key = col.key, value = key === "order" ? row.order + 1 : row[key];
        const formatted = value == null ? "—" : key === "asOf" || key === "analysisAsOf" ? String(value).slice(0, 19).replace("T", " ") + (row.provisional === true || row.provisional === "暂态／未收盘" ? "（暂态）" : "") : col.numeric
          ? Number(value).toLocaleString("zh-CN", { minimumFractionDigits: key === "volume" || key === "amount" || key.endsWith(":days") ? 0 : 2, maximumFractionDigits: key === "volume" || key.endsWith(":days") ? 0 : 2 }) + (col.percent ? "%" : "") : String(value);
        const signValue = ["latest", "change", "changePct"].includes(key) ? row.change : col.signed ? value : null;
        const sign = signValue > 0 ? "up" : signValue < 0 ? "down" : "";
        const reason = row.missing?.[key] || (col.category === "basic" ? row.error : row.analysisError) || (value == null ? col.category === "basic" ? "本地行情缺少有效数值。" : analysisDone ? "目标日行情、必要因子或暖机样本缺失。" : "正在分析本地日线…" : "");
        return `<td data-field="${escapeHTML(key)}" style="${fixedStyle.get(key) || ""}" class="${sign}" title="${escapeHTML(reason)}">${escapeHTML(formatted)}</td>`;
      }).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}" class="quotes-empty">${group.pending ? "列筛选计算中，等待完整名单数据…" : group.rules.length ? "没有股票符合当前列筛选条件，可修改条件或清除筛选。" : "当前名单没有匹配对象，可切换自选组、筛选或管理名单。"}</td></tr>`;
      $("[data-quote-status]").textContent = `${getScope().label} · 已加载 ${loaded} / ${instruments.length} 项 · 分析 ${analysed} / ${instruments.length}${analysisDone ? " 完成" : " 进行中"}${analysisError ? " · " + analysisError : ""}`;
      renderFilterStatus(group);
      root.setAttribute("aria-busy", String(loaded < instruments.length || !analysisDone));
      $("[data-quote-page]").textContent = `${page + 1} / ${pages} · 每页100项`;
      $("[data-quote-prev]").disabled = page === 0; $("[data-quote-next]").disabled = page === pages - 1;
      $("[data-quote-date]").value = date === "latest" ? "" : date;
      const times = dataTimeContext(), timeLabel = times.first ? times.first.slice(11, 19) + (times.last !== times.first ? "～" + times.last.slice(11, 19) : "") : "—";
      $("[data-quote-date-label]").textContent = date === "latest" ? `最新 · 实际交易日 ${actualDate || "计算中"} · 数据截至 ${timeLabel}${times.provisional ? "（暂态／未收盘）" : times.last ? "（收盘）" : ""}` : `历史收盘 · 实际交易日 ${actualDate || date}`;
      $("[data-quote-date-label]").title = `统一北京时间截至 ${cutoff || "待确定"}；各行数据可能缺失或停留在更早日期，汇总仅纳入目标交易日。`;
      $("[data-quote-view]").value = view; $("[data-quote-adjust]").value = getAnalysisContext().adjust;
      const groups = getGroups(), picker = $("[data-quote-group]"), options = JSON.stringify(groups.names);
      if (picker.dataset.options !== options) { picker.replaceChildren(...groups.names.map((name, i) => new Option(`${i + 1} · ${name}`, String(i)))); picker.dataset.options = options; }
      picker.value = String(groups.active);
      const selected = instruments.find(stock => stock.key === selectedKey), membership = getMembership(selectedKey), badge = $("[data-quote-membership]");
      $("[data-quote-selection]").textContent = selected ? selected.name + " · " + selected.code : "选择股票或指数";
      badge.hidden = !selected; badge.dataset.inList = String(membership.included); badge.textContent = membership.included ? "在当前列表" : "不在当前列表";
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
    function cancel() { ++generation; controller?.abort(); controller = null; if (timer) { clearTimeout(timer.id); timer.resolve(); timer = null; } cancelJob(jobId); jobId = null; loading = false; analysing = false; }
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
    function mergeAnalysis(row, fields, wantedMetrics) {
      const value = { ...(quotes.get(row.key) || {}), missing: { ...quotes.get(row.key)?.missing } };
      value.analysisAsOf = row.asOf; value.provisional = row.provisional ? "暂态／未收盘" : row.asOf ? "收盘" : null;
      value.analysisDate = row.date; value.analysisProvisional = !!row.provisional;
      for (const col of columns.filter(col => fields.includes(col.category) && (!col.metric || wantedMetrics.includes(col.metric)))) {
        const key = col.key;
        let result, reason;
        if (key.startsWith("w")) { const [n, field] = key.slice(1).split(":"); result = row.windows?.[n]?.[field]; reason = row.missing?.[`window:${n}:${field}`] || row.missing?.["window:" + n] || row.missing?.windows; }
        else if (key.startsWith("streak:")) { const field = key.slice(7); result = row.streak?.[field]; if (field === "flatContinuation" && result != null) result = result ? "平盘延续" : "否"; reason = row.missing?.[key] || row.missing?.streak; }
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
      const visible = visibleColumns(), sorting = columns.find(col => col.key === prefs().sort.key);
      const needed = [...visible, ...(sorting ? [sorting] : []), ...activeFilters().map(({ col }) => col)];
      const wantedMetrics = [...new Set(needed.map(col => col.metric).filter(id => id && metricIds.includes(id) && !completedMetrics.has(id) && !failedMetrics.has(id)))];
      const fields = ["windows", "streak"].filter(field => needed.some(col => col.category === field) && !completedFields.has(field) && !failedFields.has(field));
      if (wantedMetrics.length) fields.push("indicators");
      if (!fields.length || !instruments.length) { const changed = !analysisDone; analysisDone = true; if (changed) render(); return; }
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
          const status = await request(`/api/quotes/analysis/jobs/${job.id}/results?offset=${offset}&limit=300`, { signal });
          if (!current()) return;
          for (const row of status.rows || []) mergeAnalysis(row, fields, wantedMetrics);
          offset += (status.rows || []).length; analysed = offset; useActualDate(status.date); invalidateResults();
          if (["failed", "cancelled"].includes(status.status)) throw new Error(status.error || "分析已取消");
          if (status.status === "complete" && offset >= status.total) {
            for (const field of fields.filter(field => field !== "indicators")) completedFields.add(field);
            for (const id of wantedMetrics) completedMetrics.add(id);
            analysisDone = true; analysing = false; jobId = null; invalidateResults(); render();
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
    async function load(refresh = false, revealSelected = false) {
      cancel(); const version = generation; controller = new AbortController(); const { signal } = controller;
      buildColumns(); renderTools(); quotes = new Map(); summaryCache = new Map(); timeContext = null; cutoff = null;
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
      loading = false;
      // Columns may have changed after fast analysis finished while quotes were still pending.
      await analyse(version, signal, asOf);
      if (active && version === generation && revealSelected) { page = Math.floor(Math.max(0, ordered().findIndex(stock => stock.key === selectedKey)) / 100); render(); }
    }
    function syncScope() {
      if (!active) return;
      const scope = getScope(), next = JSON.stringify([scope.label, scope.stocks.map(stock => [stock.key, stock.name, stock.code]), getAnalysisContext()]);
      if (signature === next) { render(); return; }
      const initial = signature === null; signature = next; instruments = scope.stocks; page = 0;
      if (!instruments.some(stock => stock.key === selectedKey)) selectedKey = instruments[0]?.key || null;
      if (initial) page = Math.floor(Math.max(0, instruments.findIndex(stock => stock.key === selectedKey)) / 100);
      load(false, initial); onSelect(selectedKey); onSave();
    }
    function updateColumns() {
      buildColumns(); renderTools(); render();
      resumeData();
    }
    function resumeData() {
      if (!active || loading || analysing) return;
      if (!cutoff || loaded < instruments.length) { load(); return; }
      if (!controller || controller.signal.aborted) controller = new AbortController();
      analyse(generation, controller.signal, cutoff);
    }
    function setDate(value) { date = value || "latest"; page = 0; onSave(); if (active) load(); }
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
      if (!target || key === target || fixed.includes(key) !== fixed.includes(target)) return;
      const order = [...new Set([...(prefs().order || []), ...available().map(col => col.key)])], from = order.indexOf(key), to = order.indexOf(target);
      if (from < 0 || to < 0) return;
      order.splice(from, 1); order.splice(to, 0, key); prefs().order = order; render(); onSave();
      [...root.querySelectorAll("[data-quote-sort]")].find(node => node.dataset.quoteSort === key)?.focus();
    }
    root.addEventListener("click", event => {
      const filterButton = event.target.closest("[data-quote-filter-open]");
      if (filterButton) { openFilter(filterButton.dataset.quoteFilterOpen); return; }
      const remove = event.target.closest("[data-quote-filter-remove]");
      if (remove) { const { [remove.dataset.quoteFilterRemove]: ignored, ...remaining } = filters; filters = remaining; filterChanged(); return; }
      const button = event.target.closest("[data-quote-sort]");
      if (button) { if (suppressSort) { suppressSort = false; return; } const key = button.dataset.quoteSort, value = prefs(); value.sort = { key, direction: value.sort.key === key ? -value.sort.direction : 1 }; page = 0; render(); onSave(); return; }
      const row = event.target.closest("[data-quote-key]"); if (row) { select(row.dataset.quoteKey, { reveal: false }); focus(); }
    });
    root.addEventListener("dblclick", event => { const row = event.target.closest("[data-quote-key]"); if (row) onOpen(row.dataset.quoteKey); });
    root.addEventListener("dragstart", event => { if (event.target.closest("[data-quote-filter-open]")) { event.preventDefault(); return; } dragKey = event.target.closest("[data-quote-column]")?.dataset.quoteColumn; if (dragKey) { suppressSort = true; event.dataTransfer?.setData("text/plain", dragKey); } });
    root.addEventListener("dragover", event => { const key = event.target.closest("[data-quote-column]")?.dataset.quoteColumn; if (key && dragKey && fixed.includes(key) === fixed.includes(dragKey)) event.preventDefault(); });
    root.addEventListener("drop", event => { const key = event.target.closest("[data-quote-column]")?.dataset.quoteColumn; if (key && dragKey) { event.preventDefault(); moveColumn(dragKey, key); } dragKey = null; });
    root.addEventListener("dragend", () => { dragKey = null; setTimeout(() => { suppressSort = false; }, 0); });
    root.addEventListener("keydown", event => { const key = event.target.closest("[data-quote-sort]")?.dataset.quoteSort; if (key && event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); event.stopPropagation(); const order = visibleColumns().map(col => col.key); moveColumn(key, order[order.indexOf(key) + (event.key === "ArrowLeft" ? -1 : 1)]); } });
    root.addEventListener("change", event => {
      if (event.target.matches("[data-quote-metric]")) { metricIds = event.target.checked ? [...new Set([...metricIds, event.target.dataset.quoteMetric])] : metricIds.filter(id => id !== event.target.dataset.quoteMetric); pruneFilters(); onSave(); updateColumns(); }
      if (event.target.matches("[data-quote-visible]")) { const value = prefs(), shown = new Set(visibleColumns().map(col => col.key)); if (event.target.checked) shown.add(event.target.dataset.quoteVisible); else shown.delete(event.target.dataset.quoteVisible); value.shown = [...shown]; onSave(); updateColumns(); }
    });
    $("[data-quote-date]").addEventListener("change", event => setDate(event.target.value));
    for (const button of root.querySelectorAll("[data-quote-day]")) button.addEventListener("click", () => stepDate(Number(button.dataset.quoteDay)));
    $("[data-quote-latest]").addEventListener("click", () => setDate("latest"));
    $("[data-quote-adjust]").addEventListener("change", event => { onAdjustment(event.target.value); signature = null; syncScope(); });
    $("[data-quote-view]").addEventListener("change", event => { view = event.target.value; page = 0; onSave(); updateColumns(); });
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
      refresh: () => load(true, true), getSelected: () => cohort().pending ? null : selectedKey, getQuote: key => quotes.get(key),
      capture: () => ({ selectedKey, sort: active ? prefs().sort : preferences[view]?.sort || saved?.sort || { key: "order", direction: 1 }, date, view, metricIds, views: preferences, filters }),
      activate(value) { active = value; if (value) { syncScope(); resumeData(); } else cancel(); },
      step(delta) { const rows = ordered(), index = rows.findIndex(row => row.key === selectedKey), row = rows[Math.max(0, Math.min(rows.length - 1, index + delta))]; if (row) select(row.key); }
    };
  };
})();
