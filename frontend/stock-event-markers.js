/* Announcement events share one projection rule across price and comparison charts. */
(() => {
  "use strict";
  const storageKey = "kline30.stock-event-markers.v1";
  const colors = { bullish: "#f06475", bearish: "#3bcda2" };
  const label = event => (event.major ? "重大" : "") + (event.direction === "bullish" ? "利好" : event.direction === "bearish" ? "利空" : "未识别");
  const stamp = bar => bar.date + " " + bar.time + (bar.time.length === 5 ? ":00" : "");
  function project(events, bars, period = "30") {
    const timeline = bars.map((bar, index) => bar && ({ bar, index, at: stamp(bar) })).filter(Boolean);
    let firstDate = timeline[0]?.bar.date;
    if (period === "cycle") firstDate = timeline[0]?.bar.cycle?.labelStart?.slice(0, 10) || firstDate;
    if (firstDate && period === "month") firstDate = firstDate.slice(0, 7) + "-01";
    if (firstDate && period === "week") {
      const day = new Date(firstDate + "T00:00:00Z"); day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      firstDate = day.toISOString().slice(0, 10);
    }
    return events.map(event => {
      if (event.calendarKnown && event.effectiveDate && event.effectiveDate < firstDate) return { ...event, index: null, at: null };
      let left = 0, right = timeline.length;
      while (left < right) {
        const middle = (left + right) >> 1;
        if (timeline[middle].at <= event.publishedAt) left = middle + 1; else right = middle;
      }
      const point = timeline[left];
      return { ...event, index: point?.index ?? null, at: point ? point.bar.date + " " + point.bar.time : null };
    });
  }
  function groups(events, bars, settings, period) {
    if (!settings.enabled) return [];
    const grouped = new Map();
    for (const event of project(events, bars, period)) {
      if (event.hidden || !event.direction || !settings[event.direction === "bullish" ? "up" : "down"] || event.index === null) continue;
      const key = event.index + ":" + event.direction;
      if (!grouped.has(key)) grouped.set(key, { index: event.index, at: event.at, direction: event.direction, events: [], color: colors[event.direction], kind: "stockEvent" });
      grouped.get(key).events.push(event);
    }
    return [...grouped.values()].map(group => ({ ...group, up: group.direction === "bullish",
      title: group.events.map(event => `${label(event)} · ${event.title} · 公告 ${event.publishedAt}${event.precision === "date" ? "（仅日期，后续交易日定位）" : ""} · ${event.corrected ? "人工修正" : "自动识别"} · ${event.reason}${event.note ? " · " + event.note : ""}`).join("；") }));
  }
  function validate(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !["enabled", "up", "down"].includes(key))
      || ["enabled", "up", "down"].some(key => typeof value[key] !== "boolean")) throw new Error("个股事件显示设置无效。");
    return { enabled: value.enabled, up: value.up, down: value.down };
  }
  function createStockEventMarkers({ root, request, getContext, getBars, onChange, getStyle, onStyle, onLocate, onOpen }) {
    const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
    const safeLink = url => { try { return ["http:", "https:"].includes(new URL(url).protocol) ? url : ""; } catch { return ""; } };
    let settings = { enabled: true, up: true, down: true };
    try { const saved = JSON.parse(localStorage.getItem(storageKey)); if (saved) settings = validate(saved); } catch { /* Use usable defaults. */ }
    let context = null, signature = "", events = [], generation = 0, controller = null, timer = null, poll = null;
    let job = null, error = "", editing = null, limit = 30, saving = false, disposed = false, lastCheck = 0;
    let correctionRevision = 0;
    const confirmedCorrections = new Map();
    root.className = "stock-event-settings";
    root.innerHTML = `<div class="section-heading"><h3>个股事件</h3><label><input type="checkbox" data-stock-event-enabled> 显示标记</label></div>
      <p class="section-note" data-stock-event-stock>请选择有行情的股票。</p>
      <div class="stock-event-controls"><label><input type="checkbox" data-stock-event-up> 利好</label><label><input type="checkbox" data-stock-event-down> 利空</label>
      <label>样式<select data-stock-event-style aria-label="个股事件标记样式">${window.KlineIndicators.markerStyleOptions()}</select></label>
      <button type="button" class="btn" data-stock-event-refresh>刷新公告</button></div>
      <p class="section-note" data-stock-event-status role="status" aria-live="polite"></p>
      <details class="stock-event-method"><summary>识别与时间口径</summary><p class="section-note">按公告标题中的明确事件规则自动判断，可纠正或隐藏。普通业绩预告、否认、进展和方向冲突的标题不猜方向。盘后公告从后续交易时段定位；只有日期时按当天结束处理。原文及人工修正保存在本机服务。</p></details>
      <label class="stock-event-list-filter">事件列表<select data-stock-event-filter aria-label="筛选个股事件"><option value="all">全部公告</option><option value="bullish">利好</option><option value="bearish">利空</option><option value="unknown">未识别</option><option value="hidden">已隐藏</option></select></label>
      <div class="stock-event-list" data-stock-event-list></div><button type="button" class="text-button" data-stock-event-more hidden>显示更多</button>
      <form class="stock-event-editor" data-stock-event-editor hidden><h4 data-stock-event-edit-title></h4>
      <label>方向<select data-stock-event-direction><option value="">沿用自动判断</option><option value="bullish">利好</option><option value="bearish">利空</option></select></label>
      <label><input type="checkbox" data-stock-event-hidden> 隐藏图上标记</label><label>备注<textarea data-stock-event-note maxlength="500" rows="3"></textarea></label>
      <div class="stock-event-controls"><button type="submit" class="btn">保存纠正</button><button type="button" class="btn" data-stock-event-reset>恢复自动判断</button><button type="button" class="text-button" data-stock-event-cancel>关闭</button></div>
      <p class="section-note" data-stock-event-save-status role="status"></p></form>`;
    const el = name => root.querySelector(`[data-stock-event-${name}]`);
    function persist() { try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* Records remain on the service. */ } }
    function render() {
      for (const name of ["enabled", "up", "down"]) el(name).checked = settings[name];
      el("style").value = getStyle();
      el("stock").textContent = context ? `${context.name} ${context.key} · ${context.start} — ${context.end}` : "请选择有行情的股票。";
      const busy = !error && ["queued", "running"].includes(job?.status);
      root.setAttribute("aria-busy", String(busy));
      el("refresh").disabled = !context || busy;
      el("status").textContent = error || job?.error || (!settings.enabled ? "图上标记已关闭，本地公告和纠正仍保留。" : !context ? "等待当前个股行情。"
        : busy ? `正在获取公司公告 · ${job.processed || 0}/${job.total || 0}段，已保存的记录仍可查看。`
        : job ? `${events.length}条公告 · ${events.filter(event => event.direction && !event.hidden).length}条识别事件` : "正在准备公司公告…");
      if (job?.lastUpdated) el("status").textContent += ` · 上次成功 ${job.lastUpdated.slice(0, 19).replace("T", " ")}`;
      if (job?.coverageComplete === false && !busy) el("status").textContent += " · 范围未补齐，本地记录仍可查看。";
      const bars = context ? getBars(context.key) : [];
      const latest = bars.findLast(Boolean);
      const projected = project(events, bars, context?.period), filter = el("filter").value;
      const rows = projected.filter(event => filter === "all" || filter === "hidden" && event.hidden
        || filter === "unknown" && !event.direction || event.direction === filter);
      el("list").innerHTML = rows.slice(0, limit).map(event => {
        const url = safeLink(event.url);
        return `<article class="stock-event-row" data-stock-event-row="${esc(event.id)}"><div class="stock-event-row-heading"><strong style="color:${colors[event.direction] || "var(--muted)"}">${label(event)}</strong><time>${esc(event.publishedAt)}${event.precision === "date" ? " · 仅日期" : ""}</time></div>
          <p class="stock-event-title">${esc(event.title)}</p><p class="section-note">${event.corrected ? "人工修正" : "自动识别"}${event.hidden ? " · 已隐藏" : ""} · ${esc(event.reason)}</p>
          ${event.note ? `<p class="section-note">备注：${esc(event.note)}</p>` : ""}<p class="section-note">${event.at ? "定位 " + esc(event.at) : latest && event.publishedAt < stamp(latest) ? "当前已载入行情未包含事件落点" : "待后续行情"}</p>
          <div class="stock-event-controls">${url ? `<a class="text-button" href="${esc(url)}" target="_blank" rel="noopener noreferrer">原文</a>` : ""}<button type="button" class="text-button" data-stock-event-locate="${esc(event.id)}"${event.at ? "" : " disabled"}>定位</button><button type="button" class="text-button" data-stock-event-edit="${esc(event.id)}">纠正</button></div></article>`;
      }).join("") || '<p class="section-note">当前筛选没有公告记录。</p>';
      el("more").hidden = rows.length <= limit;
      onChange?.();
    }
    function cancel() {
      ++generation; controller?.abort(); controller = null; clearTimeout(timer); clearTimeout(poll); timer = poll = null;
    }
    function contextChanged(refresh = false, force = false) {
      if (disposed) return;
      const next = getContext(), key = next ? JSON.stringify([next.key, next.start, next.end, next.period, next.view]) : "";
      if (!refresh && !force && key === signature) return;
      const changed = key !== signature;
      cancel(); signature = key; context = next; error = ""; job = null;
      if (changed) { events = []; confirmedCorrections.clear(); editing = null; el("editor").hidden = true; limit = 30; }
      if (!context || !settings.enabled) { render(); return; }
      // Keep only the active stock while the range is being replenished.
      render();
      const token = generation;
      timer = setTimeout(() => { timer = null; load(refresh, token); }, 300);
    }
    async function load(refresh, token) {
      if (disposed || token !== generation || !context || !settings.enabled) return;
      const abort = new AbortController(); controller = abort; const captured = context;
      const current = () => !disposed && Boolean(root.ownerDocument.defaultView?.document) && token === generation && !abort.signal.aborted;
      async function update(response, readRevision) {
        if (!current()) return;
        if (!response || response.key !== captured.key || !Array.isArray(response.events)
          || response.events.some(event => event.key !== captured.key)
          || !["queued", "running", "complete", "error"].includes(response.status)) throw new Error("公告响应与当前股票不匹配。");
        job = response; events = response.events.map(event => {
          const correction = confirmedCorrections.get(event.id);
          if (correction?.revision > readRevision) return { ...event, ...Object.fromEntries(
            ["direction", "overrideDirection", "hidden", "note", "corrected"].map(key => [key, correction.event[key]])) };
          confirmedCorrections.delete(event.id);
          return event;
        }); error = ""; render();
        if (["queued", "running"].includes(job.status)) poll = setTimeout(async () => {
          poll = null;
          const readRevision = correctionRevision;
          try { await update(await request(`/api/stock-events/jobs/${encodeURIComponent(response.id)}`, { signal: abort.signal }), readRevision); }
          catch (failure) { if (current()) { error = "公告读取失败：" + failure.message; render(); } }
        }, 750);
      }
      try {
        lastCheck = Date.now();
        const readRevision = correctionRevision;
        await update(await request("/api/stock-events/jobs", { method: "POST", signal: abort.signal,
          body: { key: captured.key, start: captured.start, end: captured.end, refresh } }), readRevision);
      } catch (failure) { if (current()) { error = "公告读取失败：" + failure.message; render(); } }
    }
    function open(identity) {
      const event = events.find(row => row.id === identity); if (!event) return;
      onOpen?.();
      const row = [...el("list").children].find(node => node.dataset.stockEventRow === identity);
      row?.scrollIntoView({ block: "nearest" });
      editing = identity; el("editor").hidden = false; el("edit-title").textContent = event.title;
      el("direction").value = event.overrideDirection || "";
      el("hidden").checked = event.hidden; el("note").value = event.note || ""; el("save-status").textContent = "";
      el("editor").scrollIntoView({ block: "nearest" });
    }
    async function save(reset = false) {
      if (!editing || saving) return;
      const identity = editing, token = generation;
      saving = true; el("save-status").textContent = "正在保存…";
      for (const button of el("editor").querySelectorAll("button")) button.disabled = true;
      try {
        const event = await request(`/api/stock-events/${encodeURIComponent(identity)}/override`, { method: "POST", body: reset ? { reset: true }
          : { direction: el("direction").value || null, hidden: el("hidden").checked, note: el("note").value } });
        if (token !== generation || editing !== identity || event.key !== context?.key) return;
        confirmedCorrections.set(event.id, { revision: ++correctionRevision, event });
        events = events.map(row => row.id === event.id ? event : row); render();
        el("save-status").textContent = reset ? "已恢复自动判断。" : "已保存到本机服务。";
        el("direction").value = event.overrideDirection || "";
        el("hidden").checked = event.hidden; el("note").value = event.note || "";
      } catch (failure) { if (token === generation && editing === identity) el("save-status").textContent = "保存失败：" + failure.message; }
      finally { saving = false; for (const button of el("editor").querySelectorAll("button")) button.disabled = false; }
    }
    function restoreSettings(value) { settings = validate(value); persist(); contextChanged(false, true); }
    for (const name of ["enabled", "up", "down"]) el(name).addEventListener("change", () => {
      settings[name] = el(name).checked; persist(); if (name === "enabled") contextChanged(false, true); else render();
    });
    el("style").addEventListener("change", () => { onStyle(el("style").value); render(); });
    el("refresh").addEventListener("click", () => {
      if (!settings.enabled) { settings.enabled = true; persist(); }
      contextChanged(true);
    });
    el("filter").addEventListener("change", () => { limit = 30; render(); });
    el("more").addEventListener("click", () => { limit += 30; render(); });
    el("list").addEventListener("click", event => {
      const edit = event.target.closest("[data-stock-event-edit]");
      if (edit) open(edit.dataset.stockEventEdit);
      const locate = event.target.closest("[data-stock-event-locate]");
      if (locate) { const row = project(events, getBars(context.key), context.period).find(item => item.id === locate.dataset.stockEventLocate); if (row?.at) onLocate(row.at); }
    });
    el("editor").addEventListener("submit", event => { event.preventDefault(); save(); });
    el("reset").addEventListener("click", () => save(true));
    el("cancel").addEventListener("click", () => { editing = null; el("editor").hidden = true; });
    const checkRecent = () => { if (!document.hidden && context && settings.enabled && Date.now() - lastCheck >= 900000) contextChanged(false, true); };
    let interval = setInterval(checkRecent, 900000);
    document.addEventListener("visibilitychange", checkRecent);
    const pause = () => { disposed = true; cancel(); clearInterval(interval); document.removeEventListener("visibilitychange", checkRecent); };
    const resume = event => {
      if (!event.persisted) return;
      disposed = false; interval = setInterval(checkRecent, 900000); document.addEventListener("visibilitychange", checkRecent);
      contextChanged(false, true);
    };
    const dispose = () => { pause(); window.removeEventListener("pagehide", pause); window.removeEventListener("pageshow", resume); };
    window.addEventListener("pagehide", pause); window.addEventListener("pageshow", resume);
    render();
    return { contextChanged, open, updateView: render, getSettings: () => ({ ...settings }), validateSettings: validate, restoreSettings,
      syncStyle: () => { el("style").value = getStyle(); },
      toggle() { restoreSettings({ ...settings, enabled: !settings.enabled }); },
      getMarkers(key, bars) { return key === context?.key ? groups(events, bars, settings, context.period).map(group => ({ ...group, style: getStyle() })) : []; },
      lines(key, bars, at) { return key === context?.key ? groups(events, bars, settings, context.period).filter(group => group.at === at).map(group => group.title) : []; }, dispose };
  }
  const api = { project, groups, validate, label, colors };
  if (typeof window !== "undefined") { window.KlineStockEvents = api; window.createStockEventMarkers = createStockEventMarkers; }
  if (typeof module !== "undefined") module.exports = api;
})();
