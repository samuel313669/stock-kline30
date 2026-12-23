/* Market breadth UI; all prices and formulas remain in the backend worker. */
"use strict";
window.createIndicatorStatistics = ({ root, request, getScope, getStockCount, getSettings, getAdjustment, getCycleContext = () => null, setAdjustment, applySettings, setMarkerStyle, openStock, escapeHTML: esc }) => {
  const core = window.KlineIndicatorStats, names = window.KlineIndicatorParameters.periodNames;
  const storageKey = "kline30.indicator-statistics.v1";
  const state = { period: "day", scope: "all", lookbacks: [5, 20, 60], days: 60, start: "", end: "", cutoff: "", cutoffTime: "15:00", metric: "record:20", search: "" };
  const colors = { bull: "#f16c89", bear: "#42c7ad", neutral: "#929db4", golden: "#efad46", dead: "#8d92ef", overbought: "#ee9172", oversold: "#69a4ff", high: "#f16c89", low: "#42c7ad", volumeHigh: "#efad46", volumeLow: "#8d92ef" };
  let active = false, started = false, building = false, version = 0, result = null, detail = null, job = null;
  let timer = null, poll = null, controller = null, detailController = null, exportController = null, queryGeneration = 0, detailGeneration = 0;
  let selectedAt = null, selectedMetric = null, selectedState = null, page = 1, scopeSignature = "", settingsSignature = JSON.stringify([getSettings().dailyParameters, getSettings().periodOverrides, getSettings().priceSources, getAdjustment()]);
  let plotted = [], hoverIndex = null, plottedStates = [];
  let pendingStart = Promise.resolve();
  let pendingCancel = Promise.resolve();
  function validState(value) {
    const date = value => typeof value === "string" && (!value || /^\d{4}-\d{2}-\d{2}$/.test(value));
    return value && Object.hasOwn(names, value.period) && ["all", "list"].includes(value.scope)
      && Array.isArray(value.lookbacks) && value.lookbacks.length && value.lookbacks.every(n => core.lookbackChoices.includes(n))
      && [0, 20, 60, 120].includes(value.days) && [value.start, value.end, value.cutoff].every(date)
      && (!value.start || !value.end || value.start <= value.end)
      && typeof value.cutoffTime === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.cutoffTime)
      && typeof value.metric === "string" && /^[a-zA-Z]+(?::\d+)?$/.test(value.metric) && typeof value.search === "string" && value.search.length <= 100;
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (validState(saved)) {
      Object.assign(state, saved);
      if (![0, 20, 60, 120].includes(state.days)) state.days = 60;
      delete state.markerStyle;
    }
  } catch { }
  const save = () => { try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { } };
  const scope = () => state.scope === "all" ? null : getScope().codes;
  root.innerHTML = `<section class="panel indicator-stats-controls" aria-label="指标统计条件">
    <div class="section-heading"><div><h2>多周期指标统计</h2><p class="section-note">新高新低 · 多空数量 · 交叉与极值区 · 历史趋势</p></div><div class="indicator-stats-actions"><button class="btn" data-indicator-refresh title="刷新指标统计（Alt+R）" aria-keyshortcuts="Alt+R">刷新统计 <kbd>Alt+R</kbd></button><button class="btn" data-indicator-cancel disabled>取消计算</button></div></div>
    <div class="stats-filters"><label>股票范围<select data-indicator-scope><option value="all">全市场</option><option value="list">当前列表范围</option></select></label>
      <label>K线周期<select data-indicator-period>${Object.entries(names).map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}</select></label>
      <label>复权<select data-indicator-adjust><option value="qfq">前复权</option><option value="hfq">后复权</option><option value="none">不复权</option></select></label>
      <label>历史截止日<input type="date" data-indicator-cutoff title="留空使用最近可用行情；周月中途快照按此日期截断计算"></label>
      <label>截止时间<input type="time" data-indicator-cutoff-time value="15:00"></label><button class="btn" data-indicator-apply>应用截止时间</button></div>
    <p class="section-note stats-padding" data-indicator-scope-note></p>
    <fieldset class="indicator-record-windows"><legend>新高新低 / 天量地量比较窗口（当前周期K线根数）</legend>${core.lookbackChoices.map(n => `<label><input type="checkbox" data-indicator-lookback="${n}">${n}根</label>`).join("")}</fieldset>
    <details class="indicator-stats-parameters" data-indicator-parameters><summary>设置指标参数 · 与图表共用</summary><div data-indicator-editor></div></details>
    <p class="section-note stats-padding">日线基准及周期覆盖与图表同步；图表显隐不影响统计。停牌、缺行情、缺因子与历史不足单列，不计入多空分母。新高新低使用最高/最低价，与此前N根比较，不含当前K线。</p>
  </section>
  <div class="stats-progress" data-indicator-progress hidden><progress max="1" value="0" aria-label="指标统计计算进度"></progress><p></p></div>
  <p class="stats-status" data-indicator-status role="status" aria-live="polite">进入指标统计后开始准备行情。</p>
  <div data-indicator-results hidden>
    <section class="panel"><div class="section-heading"><div><h3>时间快照</h3><p class="section-note" data-indicator-coverage></p></div><button class="btn" data-indicator-export="indicator-summary">导出指标汇总</button></div>
      <div class="stats-filters"><label>快照日期<input type="date" data-indicator-date></label><label>时间<select data-indicator-time></select></label><span class="section-note" data-indicator-asof></span></div>
      <div class="table-scroll" tabindex="0" aria-label="指标数量与占比，可横向滚动"><table class="market-table indicator-breadth-table"><thead><tr><th>指标 / 判断规则</th><th>多头 / 新高</th><th>空头 / 新低</th><th>中性</th><th>金叉 / 天量</th><th>死叉 / 地量</th><th>超买</th><th>超卖</th><th>有效 / 总股票</th><th>不可计算</th></tr></thead><tbody data-indicator-summary></tbody></table></div>
      <details class="stats-padding"><summary>数据覆盖与统计口径</summary><p class="section-note" data-indicator-warnings></p><ul data-indicator-issues></ul><p class="section-note">各指标独立计算数量与占比，同一股票可命中多个指标。交叉分母另要求前后两根指标有效且相邻；相等为中性。周月线按自然周期汇总已收盘日线，历史截止日期之后的数据不参与。</p></details>
    </section>
    <section class="panel indicator-trend-panel"><div class="section-heading"><div><h3>历史数量趋势</h3><p class="section-note">悬停查看读数，点击定位快照；方向键逐根移动，Enter定位</p></div><button class="btn" data-indicator-export="indicator-series">导出完整趋势</button></div>
      <div class="stats-filters"><label>趋势指标<select data-indicator-metric></select></label><label>日期范围<select data-indicator-days><option value="20">最近20个交易日</option><option value="60">最近60个交易日</option><option value="120">最近120个交易日</option><option value="0">全部已加载</option><option value="custom">自定义日期</option></select></label>
      <label>开始<input type="date" data-indicator-start></label><label>结束<input type="date" data-indicator-end></label><button class="btn" data-indicator-range-apply>应用趋势日期</button></div>
      <div class="indicator-trend-legend" data-indicator-legend></div><div class="indicator-trend-wrap"><svg viewBox="0 0 900 290" role="img" aria-label="指标数量历史趋势" tabindex="0" data-indicator-plot></svg></div>
      <p class="section-note stats-padding indicator-trend-readout" data-indicator-readout aria-live="polite"></p>
    </section>
    <section class="panel" data-indicator-stock-panel><div class="section-heading"><div><h3 data-indicator-stock-title>点击上方数量查看股票</h3><p class="section-note">搜索只筛选股票明细；点击股票打开对应周期图表</p></div><button class="btn" data-indicator-export="indicator-stocks" disabled>导出全部匹配股票</button></div>
      <div class="stats-filters"><label>明细内搜索<input type="search" data-indicator-search placeholder="名称 / 代码 / 拼音 / 首字母"></label><label>指标事件样式<select data-indicator-marker-style>${window.KlineIndicators.markerStyleOptions()}</select></label></div>
      <div class="table-scroll" tabindex="0" aria-label="命中股票明细，可横向滚动"><table><thead><tr><th>股票</th><th>判断数值 / 原因</th><th>行情截至</th></tr></thead><tbody data-indicator-stocks><tr><td colspan="3" class="stats-empty">选择某个指标的数量查看明细。</td></tr></tbody></table></div>
      <div class="stats-pagination"><button class="btn" data-indicator-prev disabled>上一页</button><span data-indicator-page></span><button class="btn" data-indicator-next disabled>下一页</button></div>
    </section>
  </div>`;
  const el = name => root.querySelector(`[data-indicator-${name}]`);
  const status = message => { el("status").textContent = message; };
  const number = n => Number(n).toLocaleString("zh-CN");
  const rate = n => n === null ? "—" : n.toFixed(2) + "%";
  const editor = window.createIndicatorParameterEditor({ root: el("editor"), getSettings, getPeriod: () => state.period,
    getGroups: () => [...new Set(core.catalog(getSettings(), state.period, state.lookbacks).metrics.map(row => window.KlineIndicatorParameters.groupFor(row.id.split(":")[0])).filter(Boolean))],
    onApply: (next, message) => applySettings(next, false, message), onStatus: status });
  function syncControls() {
    el("scope").value = state.scope; el("period").value = state.period; el("adjust").value = getAdjustment();
    el("cutoff").value = state.cutoff; el("cutoff-time").value = state.cutoffTime;
    el("marker-style").value = window.KlineIndicators.markerStyleFor(getSettings(), "indicator"); el("search").value = state.search;
    for (const input of root.querySelectorAll("[data-indicator-lookback]")) input.checked = state.lookbacks.includes(Number(input.dataset.indicatorLookback));
    el("scope-note").textContent = state.scope === "all" ? `全市场 · ${number(getStockCount())}只目录股票，包含尚未打开图表的股票。` : `${getScope().label} · ${number(getScope().codes.length)}只`;
    if (state.period === "cycle") {
      const context = getCycleContext();
      el("scope-note").textContent += context ? ` · 统一参考 ${context.reference} · ${names[context.basePeriod]} · ${context.basis === "body" ? "本根收盘与开盘" : "相邻收盘涨跌"}；全部对象按参考涨跌段区间汇总。` : " · 请先打开参考股票行情。";
    }
    el("days").value = state.start || state.end ? "custom" : String(state.days);
    el("start").value = state.start; el("end").value = state.end;
    if (active && el("parameters").open) editor.render();
  }
  function invalidate() {
    if (building && job?.id) {
      const id = job.id;
      pendingCancel = pendingCancel.then(() => request(`/api/indicator-stats/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} })).catch(() => {});
    }
    version++; queryGeneration++; detailGeneration++;
    controller?.abort(); detailController?.abort(); exportController?.abort(); clearTimeout(poll); clearTimeout(timer);
    poll = timer = null;
    result = detail = null; selectedAt = null; building = false;
    el("results").hidden = true; el("progress").hidden = true; el("cancel").disabled = true;
    el("stocks").innerHTML = '<tr><td colspan="3" class="stats-empty">选择某个指标的数量查看明细。</td></tr>';
    el("stock-title").textContent = "点击上方数量查看股票"; el("prev").disabled = el("next").disabled = true;
    root.querySelector('[data-indicator-export="indicator-stocks"]').disabled = true;
  }
  function schedule() {
    const wasStarted = started || timer !== null;
    invalidate(); started = false; save(); syncControls();
    if (active && wasStarted) timer = setTimeout(() => { timer = null; compute(); }, 250);
  }
  async function compute(refresh = false) {
    invalidate(); started = true; building = true;
    const generation = version;
    controller = new AbortController();
    el("cancel").disabled = false; el("progress").hidden = false;
    status("正在准备所选股票范围的行情与指标…");
    const settings = getSettings();
    const metrics = core.catalog(settings, state.period, state.lookbacks).metrics;
    if (!metrics.some(row => row.id === state.metric)) state.metric = metrics.find(row => row.id.startsWith(state.metric.split(":")[0] + ":"))?.id || "record:" + state.lookbacks[0];
    if (!metrics.some(row => row.id === selectedMetric)) selectedMetric = selectedState = null;
    job = null;
    try {
      const previousStart = pendingStart;
      let finishStart;
      pendingStart = new Promise(resolve => { finishStart = resolve; });
      await previousStart;
      await pendingCancel;
      if (generation !== version) { finishStart(); return; }
      let created;
      try { created = await request("/api/indicator-stats/jobs", { method: "POST", body: {
        codes: scope(), period: state.period, ...(state.period === "cycle" ? { cycleContext: getCycleContext() } : {}), adjust: getAdjustment(), parameters: { dailyParameters: settings.dailyParameters, periodOverrides: settings.periodOverrides, priceSources: settings.priceSources },
        lookbacks: state.lookbacks, at: state.cutoff ? state.cutoff + " " + state.cutoffTime : null, refresh
      } });
        if (generation !== version) { await request(`/api/indicator-stats/jobs/${encodeURIComponent(created.id)}/cancel`, { method: "POST", body: {} }); return; }
      } finally { finishStart(); }
      job = created;
      await observe(job, generation);
    } catch (error) { if (generation === version && !error.cancelled) failed(error.message); }
  }
  function failed(message) {
    building = false; el("cancel").disabled = true; el("progress").hidden = true;
    status(message + " 可点击“刷新统计”重试。");
  }
  async function observe(value, generation) {
    if (generation !== version) return;
    job = value;
    const progress = el("progress").querySelector("progress"); progress.max = Math.max(1, value.total); progress.value = value.processed || 0;
    el("progress").querySelector("p").textContent = `${value.phase || "准备中"} · ${number(value.processed || 0)} / ${number(value.total || 0)}${value.current ? " · " + value.current : ""} · 复用${number(value.cached || 0)}只缓存`;
    if (value.status === "failed") { failed(value.error || "指标统计失败"); return; }
    if (value.status === "cancelled") { building = false; el("cancel").disabled = true; el("progress").hidden = true; status("计算已取消，已完成股票的缓存可在重试时复用。"); return; }
    if (value.status === "complete") {
      building = false; el("cancel").disabled = true; el("progress").hidden = true;
      await query(); return;
    }
    poll = setTimeout(async () => {
      try { await observe(await request("/api/indicator-stats/jobs/" + encodeURIComponent(value.id), { signal: controller.signal }), generation); }
      catch (error) { if (generation === version && !error.cancelled) failed(error.message); }
    }, 1000);
  }
  const queryBody = () => ({ version: job.version || job.id, at: selectedAt, metric: state.metric, days: state.days, start: state.start || null, end: state.end || null });
  async function query() {
    if (building || !job || job.status !== "complete") return;
    const generation = version, requestGeneration = ++queryGeneration;
    status("正在查询数量与历史趋势…");
    for (const button of root.querySelectorAll("[data-indicator-export]")) button.disabled = true;
    try {
      const data = await request("/api/indicator-stats/query", { method: "POST", signal: controller.signal, body: queryBody() });
      if (generation !== version || requestGeneration !== queryGeneration) return;
      result = data; selectedAt = data.at; state.metric = data.metric;
      render(); save();
      for (const kind of ["indicator-summary", "indicator-series"]) root.querySelector(`[data-indicator-export="${kind}"]`).disabled = false;
      status(`${names[data.period]} · ${data.at || "无行情"} · ${number(data.coverage.total)}只股票 · 指标数量按各自有效样本计算。${data.periodNotice || ""}`);
      if (selectedMetric && selectedState) await loadStocks();
    } catch (error) { if (generation === version && requestGeneration === queryGeneration && !error.cancelled) status(error.message + " 可刷新统计重试。"); }
  }
  function render() {
    el("results").hidden = false;
    const c = result.coverage;
    el("coverage").textContent = `行情及因子就绪 ${number(c.success)} / ${number(c.total)}只 · 文件/因子问题 ${number(c.issues.length)}只 · 略过不完整K线 ${number(c.incompleteBars)}根`;
    el("warnings").textContent = (result.warnings || []).join(" ");
    el("issues").innerHTML = c.issues.slice(0, 100).map(row => `<li>${esc(row.name)} ${esc(row.key)}：${esc(row.reason)}</li>`).join("") + (c.issues.length > 100 ? "<li>其余问题可通过各指标“不可计算”数量查看。</li>" : "");
    el("asof").textContent = result.at || "无行情";
    const dates = result.times.map(at => at.slice(0, 10));
    el("date").min = dates[0] || ""; el("date").max = dates.at(-1) || ""; el("date").value = selectedAt?.slice(0, 10) || "";
    renderTimes();
    const countCell = (row, key) => row.states.includes(key) ? `<td><button class="text-button indicator-count" type="button" data-indicator-hit="${esc(row.id)}" data-indicator-state="${key}" title="${esc(core.labels[key])} ${number(row.counts[key])}只 / 有效${number(row.denominators[key])}只">${number(row.counts[key])}<small>${rate(row.rates[key])}</small></button></td>` : '<td class="muted">—</td>';
    el("summary").innerHTML = result.summary.map(row => `<tr><th scope="row"><button type="button" class="text-button indicator-metric-title" data-indicator-trend="${esc(row.id)}">${esc(row.name)}</button><details class="indicator-rule"><summary>${esc(row.group)} · 规则</summary><p>${esc(row.rule)}</p></details></th>
      ${[row.id.startsWith("record:") ? "high" : "bull", row.id.startsWith("record:") ? "low" : "bear", "neutral", row.id.startsWith("record:") ? "volumeHigh" : "golden", row.id.startsWith("record:") ? "volumeLow" : "dead", "overbought", "oversold"].map(key => countCell(row, key)).join("")}
      <td>${number(row.eligible)} / ${number(row.scopeTotal)}</td><td><button class="text-button" data-indicator-hit="${esc(row.id)}" data-indicator-state="unavailable">${number(row.unavailable)}</button></td></tr>`).join("");
    el("metric").innerHTML = result.summary.map(row => `<option value="${esc(row.id)}">${esc(row.name)}</option>`).join(""); el("metric").value = state.metric;
    const metric = result.summary.find(row => row.id === state.metric);
    el("legend").innerHTML = metric.states.map(key => `<label style="--trend-color:${colors[key]}"><input type="checkbox" value="${key}" checked><i></i>${core.labels[key]}</label>`).join("");
    drawTrend();
  }
  function renderTimes() {
    const day = el("date").value;
    el("time").innerHTML = (result?.times || []).filter(at => at.startsWith(day + " ")).map(at => `<option value="${esc(at)}">${esc(at.slice(11))}</option>`).join("");
    if (selectedAt?.startsWith(day + " ")) el("time").value = selectedAt;
  }
  function drawTrend() {
    plotted = result?.series || []; plottedStates = [...el("legend").querySelectorAll("input:checked")].map(input => input.value);
    const svg = el("plot"), left = 55, right = 875, top = 18, bottom = 250;
    if (!plotted.length) { svg.innerHTML = '<text x="450" y="135" text-anchor="middle" fill="currentColor">所选区间没有有效时间点</text>'; el("readout").textContent = ""; return; }
    const max = Math.max(1, ...plottedStates.map(key => plotted.reduce((peak, row) => Math.max(peak, row.counts[key] || 0), 0)));
    const x = index => plotted.length > 1 ? left + index / (plotted.length - 1) * (right - left) : (left + right) / 2;
    const y = value => bottom - value / max * (bottom - top);
    const ticks = [...new Set([0, .25, .5, .75, 1].map(ratio => Math.round(max * ratio)))];
    let markup = ticks.map(value => `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}" class="grid-line"/><text x="${left - 8}" y="${y(value) + 4}" text-anchor="end" class="axis-text">${number(value)}</text>`).join("");
    const step = Math.max(1, Math.ceil(plotted.length / 1000));
    for (const key of plottedStates) {
      let path = "", drawing = false;
      for (let index = 0; index < plotted.length; index++) {
        const row = plotted[index];
        if (!row.denominators[key]) { drawing = false; continue; }
        if (drawing && index % step && index !== plotted.length - 1 && plotted[index + 1]?.denominators[key]) continue;
        path += `${drawing ? "L" : "M"}${x(index).toFixed(2)},${y(row.counts[key]).toFixed(2)} `; drawing = true;
      }
      markup += `<path d="${path}" fill="none" stroke="${colors[key]}" stroke-width="1.8" vector-effect="non-scaling-stroke" data-trend-state="${key}"/>`;
    }
    markup += `<text x="${left}" y="280" class="axis-text">${esc(plotted[0].at)}</text><text x="${right}" y="280" text-anchor="end" class="axis-text">${esc(plotted.at(-1).at)}</text><line data-trend-cursor x1="${left}" x2="${left}" y1="${top}" y2="${bottom}" stroke="#e2e9f5" stroke-dasharray="4,3" hidden/>`;
    svg.innerHTML = markup; hoverIndex = plotted.length - 1; showReadout(hoverIndex);
  }
  function showReadout(index) {
    const row = plotted[index]; if (!row) return;
    hoverIndex = index;
    el("readout").textContent = row.at + " · " + plottedStates.map(key => `${core.labels[key]} ${number(row.counts[key])}只 (${rate(row.rates[key])})`).join(" · ") + ` · 有效${number(row.eligible)} / ${number(row.scopeTotal)}只`;
    const line = el("plot").querySelector("[data-trend-cursor]");
    if (line) { const x = plotted.length > 1 ? 55 + index / (plotted.length - 1) * 820 : 465; line.removeAttribute("hidden"); line.setAttribute("x1", x); line.setAttribute("x2", x); }
  }
  function syncStockPagination() {
    const pages = detail ? Math.max(1, Math.ceil(detail.total / detail.pageSize)) : 1;
    el("prev").disabled = !detail || page <= 1;
    el("next").disabled = !detail || page >= pages;
    root.querySelector('[data-indicator-export="indicator-stocks"]').disabled = !detail;
  }
  const detailBody = (requestedPage = page) => ({ version: job.version || job.id, at: selectedAt, metric: selectedMetric, state: selectedState, search: state.search, page: requestedPage, pageSize: 60 });
  async function loadStocks(requestedPage = page) {
    if (!result || !selectedMetric || !selectedState) { syncStockPagination(); return; }
    detailController?.abort(); detailController = new AbortController();
    const generation = version, requestGeneration = ++detailGeneration;
    el("stocks").innerHTML = '<tr><td colspan="3" class="stats-empty">正在读取股票明细…</td></tr>';
    el("prev").disabled = true; el("next").disabled = true;
    root.querySelector('[data-indicator-export="indicator-stocks"]').disabled = true;
    try {
      const data = await request("/api/indicator-stats/stocks", { method: "POST", signal: detailController.signal, body: detailBody(requestedPage) });
      if (generation !== version || requestGeneration !== detailGeneration) return;
      detail = data; page = data.page;
      el("stock-title").textContent = `${data.metricName} · ${core.labels[data.state] || "不可计算"} · ${number(data.total)}只 · ${data.at || "无行情"}`;
      el("stocks").innerHTML = data.stocks.map(stock => `<tr><th scope="row"><button class="text-button" data-indicator-stock="${esc(stock.key)}">${esc(stock.name)} <small>${esc(stock.key)}</small></button></th><td>${stock.reason ? esc(stock.reason) : Object.entries(stock.values).map(([label, value]) => `${esc(label)}：${value === null ? "—" : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 6 })}`).join(" · ")}</td><td>${esc(stock.dataEnd || "—")}</td></tr>`).join("") || '<tr><td colspan="3" class="stats-empty">没有符合条件的股票。</td></tr>';
      const pages = Math.max(1, Math.ceil(data.total / data.pageSize)); el("page").textContent = `${page} / ${pages}`;
      syncStockPagination();
    } catch (error) {
      if (generation === version && requestGeneration === detailGeneration && !error.cancelled) {
        if (detail?.page) page = detail.page;
        el("stocks").innerHTML = `<tr><td colspan="3" class="stats-empty">${esc(error.message)}</td></tr>`;
        syncStockPagination();
      }
    }
  }
  root.addEventListener("change", event => {
    const target = event.target;
    if (target === el("scope")) { state.scope = target.value; schedule(); }
    else if (target === el("period")) { state.period = target.value; state.cutoff = ""; state.start = state.end = ""; schedule(); }
    else if (target === el("adjust")) { setAdjustment(target.value); }
    else if (target.dataset.indicatorLookback) {
      const ns = [...root.querySelectorAll("[data-indicator-lookback]:checked")].map(input => Number(input.dataset.indicatorLookback));
      if (!ns.length) { target.checked = true; status("至少选择一个比较窗口。"); return; }
      state.lookbacks = ns; if (!core.catalog(getSettings(), state.period, ns).metrics.some(row => row.id === state.metric)) state.metric = "record:" + ns[0]; schedule();
    } else if (target === el("metric")) { state.metric = target.value; query(); }
    else if (target === el("date")) { renderTimes(); if (el("time").value) { selectedAt = el("time").value; page = 1; query(); } else status("该日期没有已返回的K线时间点。周月中途快照可按历史截止日重新计算。"); }
    else if (target === el("time")) { selectedAt = target.value; page = 1; query(); }
    else if (target === el("days")) { if (target.value !== "custom") { state.days = Number(target.value); state.start = state.end = ""; syncControls(); query(); } }
    else if (target.closest("[data-indicator-legend]")) drawTrend();
    else if (target === el("marker-style")) setMarkerStyle(target.value);
  });
  let searchTimer = null;
  el("search").addEventListener("input", () => { state.search = el("search").value; page = 1; save(); clearTimeout(searchTimer); detailController?.abort(); detailGeneration++; searchTimer = setTimeout(loadStocks, 200); });
  root.addEventListener("click", async event => {
    const target = event.target.closest("button"); if (!target) return;
    if (target === el("refresh")) compute(true);
    else if (target === el("cancel")) {
      invalidate(); started = false; status("计算已取消，已完成缓存将在重试时复用。");
    } else if (target === el("apply")) { state.cutoff = el("cutoff").value; state.cutoffTime = el("cutoff-time").value || "15:00"; save(); compute(); }
    else if (target === el("range-apply")) { const nextStart = el("start").value, nextEnd = el("end").value; if (nextStart && nextEnd && nextStart <= nextEnd) { state.start = nextStart; state.end = nextEnd; save(); query(); } else status("请填写起止顺序正确的趋势日期。"); }
    else if (target.dataset.indicatorTrend) { state.metric = target.dataset.indicatorTrend; query(); }
    else if (target.dataset.indicatorHit) { selectedMetric = target.dataset.indicatorHit; selectedState = target.dataset.indicatorState; page = 1; await loadStocks(); el("stock-panel").scrollIntoView({ block: "nearest", behavior: "smooth" }); }
    else if (target === el("prev") || target === el("next")) {
      if (target === el("prev") && page <= 1) return;
      const pages = detail ? Math.max(1, Math.ceil(detail.total / detail.pageSize)) : page;
      const nextPage = Math.max(1, Math.min(pages, page + (target === el("next") ? 1 : -1)));
      if (nextPage === page) return;
      loadStocks(nextPage);
    }
    else if (target.dataset.indicatorStock) openStock(target.dataset.indicatorStock, { period: state.period, at: selectedAt, metric: selectedMetric, event: selectedState, lookbacks: state.lookbacks });
    else if (target.dataset.indicatorExport && result) {
      exportController?.abort(); exportController = new AbortController(); const generation = version; target.disabled = true;
      try { await window.KlineExports.download(request, target.dataset.indicatorExport, target.dataset.indicatorExport === "indicator-stocks" ? detailBody() : queryBody(), exportController.signal); if (generation === version) status("已导出当前条件下的完整结果。"); }
      catch (error) { if (generation === version && !error.cancelled) status(error.message); }
      finally { if (generation === version) target.disabled = false; }
    }
  });
  el("plot").addEventListener("mousemove", event => { if (!plotted.length) return; const rect = el("plot").getBoundingClientRect(), x = (event.clientX - rect.left) / rect.width * 900; showReadout(Math.max(0, Math.min(plotted.length - 1, Math.round((x - 55) / 820 * (plotted.length - 1))))); });
  el("plot").addEventListener("click", () => { if (hoverIndex !== null && plotted[hoverIndex]) { selectedAt = plotted[hoverIndex].at; page = 1; query(); } });
  el("plot").addEventListener("keydown", event => { if (!plotted.length) return; if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); showReadout(event.key === "Home" ? 0 : event.key === "End" ? plotted.length - 1 : Math.max(0, Math.min(plotted.length - 1, (hoverIndex ?? plotted.length - 1) + (event.key === "ArrowRight" ? 1 : -1)))); } else if (event.key === "Enter") { event.preventDefault(); selectedAt = plotted[hoverIndex ?? 0].at; page = 1; query(); } });
  el("parameters").addEventListener("toggle", () => { if (active && el("parameters").open) editor.render(); });
  syncControls();
  return {
    activate(value = true) { active = value; if (!active) { editor.suspend(); return; } syncControls(); if (!started) compute(); },
    scopeChanged() { const signature = getScope().codes.join(","); syncControls(); if (signature !== scopeSignature) { scopeSignature = signature; if (state.scope === "list") schedule(); } },
    settingsChanged() { el("marker-style").value = window.KlineIndicators.markerStyleFor(getSettings(), "indicator"); const settings = getSettings(), signature = JSON.stringify([settings.dailyParameters, settings.periodOverrides, settings.priceSources, getAdjustment(), state.period === "cycle" ? getCycleContext() : null]); if (signature !== settingsSignature) { settingsSignature = signature; schedule(); } },
    shortcut(key) { if (key === "r") { compute(true); return true; } if (key === "/") { el("search").focus(); return true; } return false; },
    captureState() { return JSON.parse(JSON.stringify(state)); },
    validateState(value) { if (!validState(value)) throw new Error("方案指标统计设置无效。"); },
    restoreState(value) { if (!value) return; this.validateState(value); Object.assign(state, value); delete state.markerStyle; save(); started = false; invalidate(); syncControls(); }
  };
};
