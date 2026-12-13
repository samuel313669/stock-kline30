/* Fixed-date candidate filtering, separate from the chart's moving window. */
"use strict";
(() => {
  const modes = { amplitude: "整段振幅", maxAmplitude: "单根最大振幅", avgAmplitude: "单根平均振幅" };
  const fields = ["returnPct", ...Object.keys(modes)];
  const defaults = () => ({ enabled: false, start: "", end: "", change: { enabled: false, operator: "range", min: null, max: null }, amplitude: { enabled: false, operator: "range", min: null, max: null, mode: "amplitude" } });
  const clone = value => JSON.parse(JSON.stringify(value));
  const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
  function validate(value, today) {
    if (!value || typeof value.enabled !== "boolean" || value.enabled !== Boolean(value.change?.enabled || value.amplitude?.enabled)) throw new Error("对象过滤开关无效。");
    const next = { ...value, change: value.change && { ...value.change }, amplitude: value.amplitude && { ...value.amplitude } };
    for (const [key, label] of [["change", "涨跌幅"], ["amplitude", "振幅"]]) {
      const rule = next[key];
      if (rule && rule.operator === undefined) rule.operator = "range";
      if (!rule || !["range", "gt", "lt"].includes(rule.operator)) throw new Error(label + "比较方式无效。");
      if (rule.operator === "gt") rule.max = null;
      if (rule.operator === "lt") rule.min = null;
      if (!rule || typeof rule.enabled !== "boolean" || [rule.min, rule.max].some(bound => bound !== null && (typeof bound !== "number" || !Number.isFinite(bound) || key === "amplitude" && bound < 0))) throw new Error(label + "范围无效。");
      if (rule.min !== null && rule.max !== null && rule.min > rule.max) throw new Error(label + "最小值不能大于最大值。");
      if (rule.enabled && rule.operator !== "range" && rule[rule.operator === "gt" ? "min" : "max"] === null) throw new Error(label + "阈值须为有限数。");
      if (rule.enabled && rule.min === null && rule.max === null) throw new Error(label + "至少填写一个上下限。");
    }
    if (!Object.hasOwn(modes, value.amplitude.mode)) throw new Error("振幅模式无效。");
    if (value.enabled && (!validDate(value.start) || !validDate(value.end) || value.start > value.end || today && value.end > today)) throw new Error("起止日期无效，起日不能晚于末日，末日不能晚于今天。");
    return clone(next);
  }
  const inRange = (value, rule) => Number.isFinite(value) && (rule.operator === "gt" ? value > rule.min : rule.operator === "lt" ? value < rule.max
    : (rule.min === null || value >= rule.min) && (rule.max === null || value <= rule.max));
  function verdict(row, settings) {
    const tests = [];
    if (settings.change.enabled) tests.push([row?.returnPct, settings.change]);
    if (settings.amplitude.enabled) tests.push([row?.[settings.amplitude.mode], settings.amplitude]);
    if (!settings.enabled || tests.some(([value, rule]) => inRange(value, rule))) return "matched";
    return tests.some(([value]) => !Number.isFinite(value)) ? "unknown" : "unmatched";
  }
  function create({ dialog, chartRoot, request, getCandidates, getContext, getWindow, onChange, onSelect, initial }) {
    const doc = dialog.ownerDocument, win = doc.defaultView, storageKey = "kline30.comparison-filter.v1";
    const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
    dialog.innerHTML = `<div class="section-heading"><h3 id="comparison-filter-title">过滤对比对象</h3><button class="btn" type="button" data-filter-close>完成</button></div>
      <p class="section-note">按固定日期过滤当前列表与手动加入对象，股票、行业及概念指数统一筛选；启用的条件任意满足即可保留。</p>
      <div class="comparison-filter-dates"><label>起始日期<input type="date" data-filter-start></label><label>结束日期<input type="date" data-filter-end></label><button class="btn" type="button" data-filter-window>取当前窗口</button></div>
      <fieldset><legend><label><input type="checkbox" data-filter-change-enabled>按区间涨跌幅过滤</label></legend><label>比较方式<select data-filter-change-operator><option value="range">区间</option><option value="gt">大于</option><option value="lt">小于</option></select></label><div class="comparison-filter-bounds"><label><span data-filter-change-min-label>最小值 / %</span><input type="number" step="any" data-filter-change-min placeholder="不限"></label><label><span data-filter-change-max-label>最大值 / %</span><input type="number" step="any" data-filter-change-max placeholder="不限"></label></div><p class="section-note">末日收盘相对首日收盘，允许负值；区间包含上下限，大于／小于不含相等值，使用未舍入原值比较。</p></fieldset>
      <fieldset><legend><label><input type="checkbox" data-filter-amplitude-enabled>按振幅过滤</label></legend><label>振幅模式<select data-filter-mode>${Object.entries(modes).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select></label><label>比较方式<select data-filter-amplitude-operator><option value="range">区间</option><option value="gt">大于</option><option value="lt">小于</option></select></label><div class="comparison-filter-bounds"><label><span data-filter-amplitude-min-label>最小值 / %</span><input type="number" min="0" step="any" data-filter-amplitude-min placeholder="不限"></label><label><span data-filter-amplitude-max-label>最大值 / %</span><input type="number" min="0" step="any" data-filter-amplitude-max placeholder="不限"></label></div><p class="section-note">振幅须非负；区间包含上下限，大于／小于不含相等值。整段最高减最低除以首日收盘；单根振幅按当前K线周期计算，使用全部交易时段。</p></fieldset>
      <p class="comparison-filter-error" data-filter-error role="alert"></p><div class="comparison-filter-actions"><button class="btn" type="button" data-filter-apply>应用过滤</button><button class="btn" type="button" data-filter-clear>清除过滤</button></div>
      <p class="section-note" data-filter-status role="status" aria-live="polite"></p><details data-filter-details><summary>筛选指标与排除明细</summary><div class="table-scroll" tabindex="0"><table class="market-table"><thead><tr><th>对象</th><th>区间涨跌幅</th><th>振幅</th><th>结果 / 原因</th></tr></thead><tbody data-filter-rows></tbody></table></div><div class="comparison-pagination"><button class="btn" type="button" data-filter-prev>上一页</button><span data-filter-page></span><button class="btn" type="button" data-filter-next>下一页</button></div></details>`;
    const el = name => dialog.querySelector(`[data-filter-${name}]`);
    const button = doc.createElement("button"); button.className = "btn"; button.type = "button"; button.textContent = "过滤对象";
    button.dataset.comparisonFilter = ""; button.setAttribute("aria-haspopup", "dialog"); button.setAttribute("aria-controls", dialog.id);
    chartRoot.querySelector(".comparison-chart-actions").prepend(button);
    const summary = doc.createElement("p"); summary.className = "stats-padding section-note comparison-filter-summary"; summary.dataset.comparisonFilterSummary = ""; summary.setAttribute("role", "status");
    chartRoot.querySelector(".comparison-chart-heading").after(summary);
    let state = defaults(), active = false, pending = false, ready = false, disposed = false, generation = 0, signature = "", controller = null;
    let rows = new Map(), candidates = [], actual = null, processed = 0, page = 0, notice = "", wanted = null, notifyQueued = false;
    const cache = new Map();
    try { state = validate(initial ?? JSON.parse(win.localStorage.getItem(storageKey)), getContext().today); } catch { /* Legacy settings start without filtering. */ }
    const save = () => { try { win.localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* Keep in-memory settings. */ } };
    function notify() {
      render();
      if (notifyQueued || disposed) return;
      notifyQueued = true; queueMicrotask(() => { notifyQueued = false; if (!disposed) onChange?.(); });
    }
    function metricReason(row) {
      return [state.change.enabled && row?.reasons?.returnPct, state.amplitude.enabled && row?.reasons?.[state.amplitude.mode]].filter(Boolean).join("；");
    }
    function render() {
      const counts = { matched: 0, unmatched: 0, unknown: 0 };
      for (const stock of candidates) counts[verdict(rows.get(stock.key), state)]++;
      const ctx = getContext(), labels = ctx.periodLabel || ctx.period;
      const text = !state.enabled ? "对象过滤未开启" : pending ? `正在筛选 ${processed} / ${candidates.length} 项 · ${state.start} — ${state.end} · ${labels}`
        : `${state.start} — ${state.end} · ${labels} · 任意满足 · 保留 ${counts.matched} / ${candidates.length} 项 · 不符合 ${counts.unmatched} · 无法判断 ${counts.unknown}`
          + (actual?.start ? ` · 实际 ${actual.start} — ${actual.end} · ${actual.calendar}` : ready ? " · 区间内没有已收盘共同交易日" : " · 等待行情")
          + (state.amplitude.enabled ? " · " + modes[state.amplitude.mode] : "");
      el("status").textContent = summary.textContent = text + (notice ? " · " + notice : "");
      summary.hidden = !state.enabled && !notice;
      button.setAttribute("aria-pressed", String(state.enabled));
      chartRoot.dataset.filterPending = String(pending); chartRoot.dataset.filterMatched = ready ? counts.matched : 0;
      if (!dialog.open) return;
      const pages = Math.max(1, Math.ceil(candidates.length / 60)); page = Math.min(page, pages - 1);
      const reading = value => Number.isFinite(value) ? (value > 0 ? "+" : "") + value.toFixed(2) + "%" : "—";
      el("rows").innerHTML = candidates.slice(page * 60, (page + 1) * 60).map(stock => {
        const row = rows.get(stock.key), result = verdict(row, state), label = !ready ? "等待完成" : { matched: "保留", unmatched: "不符合", unknown: "无法判断" }[result];
        return `<tr><th>${esc(stock.name)} ${esc(stock.code)}</th><td>${reading(row?.returnPct)}</td><td>${reading(row?.[state.amplitude.mode])}</td><td>${esc(label + (metricReason(row) ? "；" + metricReason(row) : ""))}</td></tr>`;
      }).join("");
      el("page").textContent = `${page + 1} / ${pages} · ${candidates.length} 项`;
      el("prev").disabled = page === 0; el("next").disabled = page === pages - 1;
    }
    function writeDraft() {
      el("start").value = state.start; el("end").value = state.end;
      for (const name of ["change", "amplitude"]) {
        el(name + "-enabled").checked = state[name].enabled;
        el(name + "-operator").value = state[name].operator;
        for (const bound of ["min", "max"]) el(name + "-" + bound).value = state[name][bound] ?? "";
        comparisonControls(name);
      }
      el("mode").value = state.amplitude.mode; el("error").textContent = "";
    }
    function comparisonControls(name) {
      const operator = el(name + "-operator").value;
      for (const bound of ["min", "max"]) {
        const input = el(name + "-" + bound), off = operator === (bound === "min" ? "lt" : "gt");
        input.closest("label").hidden = off; input.disabled = off;
        el(name + "-" + bound + "-label").textContent = operator === "range" ? (bound === "min" ? "最小值 / %" : "最大值 / %") : "阈值 / %";
        input.placeholder = operator === "range" ? "不限" : "必填";
      }
    }
    function draft() {
      const value = defaults(); value.start = el("start").value; value.end = el("end").value;
      for (const name of ["change", "amplitude"]) {
        value[name].enabled = el(name + "-enabled").checked;
        value[name].operator = el(name + "-operator").value;
        for (const bound of ["min", "max"]) {
          const input = el(name + "-" + bound);
          if (value[name].operator === (bound === "min" ? "lt" : "gt")) continue;
          if (input.validity.badInput) throw new Error("上下限须为有效数字。");
          value[name][bound] = input.value === "" ? null : Number(input.value);
        }
      }
      value.enabled = value.change.enabled || value.amplitude.enabled; value.amplitude.mode = el("mode").value;
      return validate(value, getContext().today);
    }
    function useWindow() {
      const range = getWindow();
      if (range?.start && range.end) { el("start").value = (range.labelStart || range.start).slice(0, 10); el("end").value = range.end.slice(0, 10); }
    }
    function open() {
      candidates = getCandidates().stocks;
      writeDraft(); if (!state.start || !state.end) useWindow();
      dialog.showModal(); render(); el("start").focus();
    }
    function cancel() { controller?.abort(); controller = null; ++generation; pending = false; }
    function scope(source = getCandidates()) {
      candidates = source.stocks;
      sync(source);
      const filtered = !state.enabled ? candidates : ready ? candidates.filter(stock => verdict(rows.get(stock.key), state) === "matched") : [];
      const keys = new Set(filtered.map(stock => stock.key));
      return { ...source, stocks: filtered, added: source.added.filter(stock => keys.has(stock.key)), label: source.label + (state.enabled ? " / 日期过滤" : "") };
    }
    function sync(source = getCandidates(), force = false, refresh = false) {
      candidates = source.stocks;
      const ctx = getContext();
      if (!active || !state.enabled || !ctx.reference) { render(); return; }
      const contextKey = JSON.stringify([state.start, state.end, ctx.period, ctx.adjust, ctx.reference, ctx.baselineDate, ctx.cycleContext]);
      const next = JSON.stringify([contextKey, state.amplitude.enabled, candidates.map(stock => stock.key).sort()]);
      if (!force && next === signature) return;
      cancel(); signature = next; notice = ""; rows = new Map(); actual = null; ready = false; processed = 0;
      let stored = cache.get(contextKey);
      if (!stored) { stored = { rows: new Map(), range: null }; cache.set(contextKey, stored); }
      while (cache.size > 8) cache.delete(cache.keys().next().value);
      const missing = [];
      for (const stock of candidates) {
        const saved = stored.rows.get(stock.key);
        if (saved && (!state.amplitude.enabled || saved.amplitudes)) rows.set(stock.key, saved.row); else missing.push(stock.key);
      }
      processed = rows.size; actual = stored.range;
      if (!missing.length) { ready = true; notify(); finishSelection(); return; }
      pending = true; notify();
      const token = generation, abort = new AbortController(); controller = abort;
      let offset = 0, rangeSignature = actual ? JSON.stringify(actual) : null;
      async function worker() {
        while (active && token === generation && offset < missing.length) {
          const codes = missing.slice(offset, offset += 8);
          try {
            const data = await request("/api/stock-comparison/filter-metrics", { method: "POST", signal: abort.signal,
              body: { codes, reference: ctx.reference, baselineDate: ctx.baselineDate, start: state.start, end: state.end, period: ctx.period, cycleContext: ctx.cycleContext, adjust: ctx.adjust, refresh, includeAmplitude: state.amplitude.enabled } });
            if (!active || token !== generation || abort.signal.aborted) return;
            if (data.period !== ctx.period || data.adjust !== ctx.adjust || typeof data.calendar !== "string"
              || ![data.start, data.end].every(date => date === null || validDate(date)) || Boolean(data.start) !== Boolean(data.end)
              || data.start && (data.start < state.start || data.end > state.end || data.start > data.end)
              || !Array.isArray(data.rows) || data.rows.length !== codes.length || new Set(data.rows.map(row => row.key)).size !== codes.length
              || data.rows.some(row => !codes.includes(row.key) || fields.some(field => row[field] !== null && !Number.isFinite(row[field]) || typeof row.reasons?.[field] !== "string"))) throw new Error("对象过滤响应无效，请重试或重启行情服务。");
            const range = { start: data.start, end: data.end, calendar: data.calendar }, identity = JSON.stringify(range);
            if (rangeSignature !== null && identity !== rangeSignature) throw new Error("共同交易日历已变化，请刷新后重新过滤。");
            rangeSignature = identity; actual = stored.range = range;
            for (const row of data.rows) { rows.set(row.key, row); stored.rows.set(row.key, { row, amplitudes: state.amplitude.enabled }); }
          } catch (error) {
            if (!active || token !== generation || abort.signal.aborted) return;
            for (const key of codes) rows.set(key, { key, ...Object.fromEntries(fields.map(field => [field, null])), reasons: Object.fromEntries(fields.map(field => [field, error.message])) });
          }
          processed += codes.length; render(); await new Promise(resolve => win.setTimeout(resolve, 0));
        }
      }
      Promise.all([worker(), worker()]).then(() => { if (!disposed && active && token === generation) { pending = false; ready = true; notify(); finishSelection(); } });
    }
    function finishSelection() {
      if (!wanted) return;
      const key = wanted; wanted = null;
      if (verdict(rows.get(key), state) === "matched") onSelect?.(key);
      else { notice = "所选对象未满足过滤条件：" + (metricReason(rows.get(key)) || "指标不在范围内"); render(); }
    }
    function apply(value) {
      state = validate(value, getContext().today); save(); notice = ""; signature = "";
      if (!state.enabled) { cancel(); ready = false; rows.clear(); notify(); }
      else sync(getCandidates(), true);
    }
    button.addEventListener("click", open); el("close").addEventListener("click", () => dialog.close());
    el("window").addEventListener("click", useWindow);
    for (const name of ["change", "amplitude"]) el(name + "-operator").addEventListener("change", () => comparisonControls(name));
    el("apply").addEventListener("click", () => { try { apply(draft()); el("error").textContent = ""; } catch (error) { el("error").textContent = error.message + " 上次已应用的过滤保持有效。"; } });
    el("clear").addEventListener("click", () => { apply(defaults()); writeDraft(); useWindow(); });
    for (const type of ["input", "change"]) dialog.addEventListener(type, () => { el("error").textContent = ""; });
    el("prev").addEventListener("click", () => { page--; render(); }); el("next").addEventListener("click", () => { page++; render(); });
    render();
    return { open, scope, enabled: () => state.enabled, pending: () => pending, capture: () => clone(state),
      range: () => state.enabled ? { start: state.start, end: state.end,
        actualStart: ready ? actual?.start || null : null, actualEnd: ready ? actual?.end || null : null } : null,
      validate: value => validate(value, getContext().today),
      restore(value) { cancel(); state = validate(value ?? defaults(), getContext().today); ready = false; signature = ""; rows.clear(); save(); notify(); },
      activate(value) { active = value; if (!active) { cancel(); signature = ""; } },
      refresh() { cancel(); cache.clear(); signature = ""; ready = false; if (state.enabled) sync(getCandidates(), true, true); },
      select(key) { if (!state.enabled || ready && verdict(rows.get(key), state) === "matched") return true; wanted = key; if (ready) finishSelection(); else { notice = "正在筛选所选对象…"; render(); } return false; },
      reason(key) { return state.enabled && ready && verdict(rows.get(key), state) !== "matched" ? metricReason(rows.get(key)) || "未满足过滤条件" : ""; },
      dispose() { disposed = true; active = false; cancel(); button.remove(); summary.remove(); } };
  }
  const api = { defaults, validate, verdict, modes, create };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window === "object") window.ComparisonFilter = api;
})();
