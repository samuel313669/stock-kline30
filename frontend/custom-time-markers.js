/* User annotations use Beijing wall-clock times and only map to loaded candles. */
(() => {
  "use strict";
  const storageKey = "kline30.custom-time-markers.v1";
  const defaults = () => ({ version: 1, enabled: true, markers: [] });
  function validAt(at) {
    if (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/.test(at)) return false;
    const date = new Date(at.slice(0, 10) + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === at.slice(0, 10);
  }
  function normalize(value) {
    if (!value || value.version !== 1 || typeof value.enabled !== "boolean" || !Array.isArray(value.markers)
      || value.markers.length > 1000) throw new Error("自定义时间标记配置无效，最多保存1000条。");
    const ids = new Set();
    const markers = value.markers.map(row => {
      if (!row || typeof row.id !== "string" || !/^[\w-]{1,80}$/.test(row.id) || ids.has(row.id)
        || !validAt(row.at) || typeof row.label !== "string" || row.label.length > 100
        || typeof row.color !== "string" || !/^#[0-9a-f]{6}$/i.test(row.color) || typeof row.visible !== "boolean"
        || row.key !== null && (typeof row.key !== "string" || !/^[\w:-]{1,100}$/.test(row.key))) {
        throw new Error("自定义时间标记须包含有效日期时间、对象、颜色和不超过100字的备注，编号不得重复。");
      }
      ids.add(row.id);
      return { id: row.id, at: row.at, label: row.label, color: row.color, key: row.key, visible: row.visible };
    });
    return { version: 1, enabled: value.enabled, markers };
  }
  const stamp = bar => bar.date + " " + bar.time.slice(0, 5);
  const weekStart = date => {
    const day = new Date(date + "T00:00:00Z");
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
    return day.toISOString().slice(0, 10);
  };
  function project(markers, bars, { period = "30", periodStarts = {}, cycles = {}, cycleContext = null } = {}) {
    const timeline = bars.flatMap((bar, index) => bar ? [{ bar, index, at: stamp(bar) }] : []);
    return markers.map(marker => {
      let left = 0, right = timeline.length;
      const target = ["day", "week", "month"].includes(period) ? marker.at.slice(0, 10) + " 00:00" : marker.at;
      while (left < right) {
        const middle = (left + right) >> 1;
        if (timeline[middle].at < target) left = middle + 1; else right = middle;
      }
      const point = timeline[left];
      let matches = false;
      if (point) {
        const { bar } = point, day = marker.at.slice(0, 10);
        if (period === "day") matches = bar.date === day;
        else if (["week", "month"].includes(period)) {
          const start = periodStarts[bar.date] || (period === "week" ? weekStart(bar.date) : bar.date.slice(0, 7) + "-01");
          matches = start <= day && day <= bar.date;
        } else if (period === "cycle") {
          const interval = bar.cycle || cycles[point.at];
          if (interval) {
            const rawStart = interval.labelStart || interval.start;
            let cycleStart = rawStart;
            const base = cycleContext?.basePeriod;
            if (["day", "week", "month"].includes(base) || (!base && rawStart.endsWith(" 15:00") && interval.end.endsWith(" 15:00") && timeline.every(p => p.bar.time.startsWith("15:00")))) {
              cycleStart = rawStart.slice(0, 10) + " 00:00";
            } else {
              const minutes = Number(base);
              if (Number.isFinite(minutes) && minutes > 0) {
                const endMin = Number(rawStart.slice(11, 13)) * 60 + Number(rawStart.slice(14, 16));
                const session = endMin <= 690 ? 570 : 780;
                const startMin = Math.max(session, endMin - minutes);
                cycleStart = `${rawStart.slice(0, 10)} ${String(Math.floor(startMin / 60)).padStart(2, "0")}:${String(startMin % 60).padStart(2, "0")}`;
              }
            }
            matches = cycleStart <= marker.at && marker.at <= interval.end;
          }
        } else {
          const minutes = Number(period), end = Number(bar.time.slice(0, 2)) * 60 + Number(bar.time.slice(3, 5));
          const minute = Number(marker.at.slice(11, 13)) * 60 + Number(marker.at.slice(14, 16));
          const session = end <= 690 ? 570 : 780, start = Math.max(session, end - minutes);
          matches = bar.date === day && Number.isFinite(minutes) && minutes > 0
            && minute <= end && (minute > start || minute === session && start === session);
        }
      }
      return { ...marker, index: matches ? point.index : null, targetAt: matches ? point.at : null,
        title: "自定义时间 · " + marker.at + (marker.label ? " · " + marker.label : "") };
    });
  }
  function create({ root, getContext, onChange, onLocate, esc }) {
    let settings = defaults(), editing = null, contextKey = null, projectionCache = null;
    let loadError = "";
    try { const saved = JSON.parse(localStorage.getItem(storageKey)); if (saved) settings = normalize(saved); }
    catch { loadError = "已保存的自定义时间标记无效，已使用默认配置。"; }
    root.className = "custom-time-marker-settings";
    root.innerHTML = `<div class="section-heading"><h3>自定义时间标记</h3><label><input type="checkbox" data-custom-time-enabled> 显示标记</label></div>
      <p class="section-note">时间按北京时间解释，以竖线贯穿主副图。分钟线定位到包含该时刻的K线，日／周／月及涨跌段定位到对应周期；非交易时段或行情未覆盖时保留记录并提示。</p>
      <form data-custom-time-form class="custom-time-marker-form"><label>日期和时间<input type="datetime-local" step="60" required data-custom-time-at aria-label="自定义标记日期和时间"></label>
      <label>备注<input type="text" maxlength="100" data-custom-time-label aria-label="自定义时间标记备注" placeholder="可选，最多100字"></label>
      <div class="custom-time-marker-fields"><label>作用范围<select data-custom-time-scope aria-label="自定义时间标记作用范围"><option value="current">当前对象</option><option value="all">全部对象</option></select></label>
      <label>颜色<input type="color" value="#bb9af7" data-custom-time-color aria-label="自定义时间标记颜色"></label></div>
      <div class="custom-time-marker-actions"><button class="btn" type="submit" data-custom-time-save>添加标记</button><button class="btn" type="button" data-custom-time-current>使用当前K线时间</button><button class="text-button" type="button" data-custom-time-cancel hidden>取消修改</button></div></form>
      <p class="section-note" data-custom-time-status role="status" aria-live="polite"></p><p class="section-note" data-custom-time-summary></p><div data-custom-time-list class="custom-time-marker-list"></div>`;
    const el = name => root.querySelector("[data-custom-time-" + name + "]");
    const snapshot = () => ({ ...settings, markers: settings.markers.map(row => ({ ...row })) });
    function save(message) {
      try { localStorage.setItem(storageKey, JSON.stringify(settings)); el("status").textContent = message; }
      catch { el("status").textContent = "浏览器无法保存，标记仅在本次打开页面内保留。"; }
      render(); onChange();
    }
    function reset() {
      editing = null; el("save").textContent = "添加标记"; el("cancel").hidden = true;
      el("at").value = ""; el("label").value = ""; el("color").value = "#bb9af7"; el("scope").value = "current";
      el("scope").querySelector('[value="existing"]')?.remove();
    }
    function rows(context = getContext()) {
      return project(settings.markers.filter(row => row.key === null || row.key === context?.key), context?.bars || [], context || {});
    }
    function render() {
      const context = getContext(), key = context?.key || null;
      if (contextKey !== key) { reset(); contextKey = key; }
      const matches = new Map(rows(context).map(row => [row.id, row]));
      el("enabled").checked = settings.enabled;
      el("current").disabled = !context?.currentAt;
      el("summary").textContent = `已保存 ${settings.markers.length} 条 · 当前对象适用 ${matches.size} 条`;
      el("list").innerHTML = [...settings.markers].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map(row => {
        const point = matches.get(row.id);
        const state = !row.visible ? "已隐藏" : !point ? "其他对象" : point.index === null ? "非交易时段或行情未覆盖" : "对应K线 " + point.targetAt;
        return `<article data-custom-time-row="${row.id}" class="custom-time-marker-row"><div><i style="background:${row.color}" aria-hidden="true"></i><b>${esc(row.at)}</b></div>
          <p>${esc(row.label || "自定义时间")}</p><p class="section-note">${esc(row.key === null ? "全部对象" : row.key)} · ${esc(state)}</p>
          <div class="custom-time-marker-actions"><button class="text-button" type="button" data-custom-time-locate="${row.id}" ${!point || point.index === null ? "disabled" : ""}>定位</button><button class="text-button" type="button" data-custom-time-edit="${row.id}">修改</button><button class="text-button" type="button" data-custom-time-toggle="${row.id}">${row.visible ? "隐藏" : "显示"}</button><button class="text-button" type="button" data-custom-time-delete="${row.id}">删除</button></div></article>`;
      }).join("") || '<p class="section-note">暂无自定义时间标记。</p>';
    }
    el("form").addEventListener("submit", event => {
      event.preventDefault();
      const context = getContext(), at = el("at").value.replace("T", " ");
      if (!validAt(at)) { el("status").textContent = "请选择有效的日期和时间，精确到分钟。"; return; }
      if (el("scope").value === "current" && !context?.key) { el("status").textContent = "请先选择有行情的对象，或将作用范围设为全部对象。"; return; }
      const previous = settings.markers.find(row => row.id === editing);
      const row = { id: editing || "time-" + crypto.randomUUID(), at, label: el("label").value.trim(), color: el("color").value,
        key: el("scope").value === "all" ? null : el("scope").value === "existing" ? previous.key : context.key, visible: previous?.visible ?? true };
      try { settings = normalize({ ...settings, markers: editing ? settings.markers.map(item => item.id === editing ? row : item) : [...settings.markers, row] }); }
      catch (error) { el("status").textContent = error.message; return; }
      reset(); save(previous ? "时间标记已修改。" : "时间标记已添加。");
    });
    el("enabled").addEventListener("change", () => { settings.enabled = el("enabled").checked; save("时间标记显示设置已保存。"); });
    el("current").addEventListener("click", () => { const at = getContext()?.currentAt; if (at) { el("at").value = at.replace(" ", "T"); el("label").focus(); } });
    el("cancel").addEventListener("click", () => { reset(); el("status").textContent = ""; });
    el("list").addEventListener("click", event => {
      const button = event.target.closest("button"); if (!button) return;
      const action = ["locate", "edit", "toggle", "delete"].find(name => button.hasAttribute("data-custom-time-" + name));
      if (!action) return;
      const id = button.getAttribute("data-custom-time-" + action), row = settings.markers.find(item => item.id === id);
      if (!row) return;
      if (action === "locate") { const point = rows().find(item => item.id === id); if (point?.targetAt) onLocate(point.targetAt); return; }
      if (action === "edit") {
        el("scope").querySelector('[value="existing"]')?.remove();
        editing = id; el("at").value = row.at.replace(" ", "T"); el("label").value = row.label; el("color").value = row.color;
        if (row.key && row.key !== getContext()?.key) {
          const option = document.createElement("option"); option.value = "existing"; option.textContent = "原对象 " + row.key; el("scope").append(option);
        }
        el("scope").value = row.key === null ? "all" : row.key === getContext()?.key ? "current" : "existing";
        el("save").textContent = "保存修改"; el("cancel").hidden = false;
        el("form").scrollIntoView?.({ block: "nearest" }); el("at").focus(); return;
      }
      settings.markers = action === "delete" ? settings.markers.filter(item => item.id !== id)
        : settings.markers.map(item => item.id === id ? { ...item, visible: !item.visible } : item);
      if (editing === id && action === "delete") reset();
      save(action === "delete" ? "时间标记已删除。" : "时间标记显示设置已保存。");
    });
    render(); el("status").textContent = loadError;
    return { updateView: render, getSettings: snapshot, validateSettings: normalize,
      restoreSettings(value) { settings = normalize(value); reset(); save("自定义时间标记已恢复。"); },
      getMarkers(key, bars, options = {}) {
        if (!settings.enabled) return [];
        const cycleBase = options.cycleContext?.basePeriod || null;
        if (projectionCache?.markers === settings.markers && projectionCache.bars === bars && projectionCache.key === key
          && projectionCache.period === options.period && projectionCache.starts === options.periodStarts
          && projectionCache.cycles === options.cycles && projectionCache.cycleBase === cycleBase) return projectionCache.result;
        const result = project(settings.markers.filter(row => row.visible && (row.key === null || row.key === key)), bars, options).filter(row => row.index !== null);
        projectionCache = { markers: settings.markers, bars, key, period: options.period, starts: options.periodStarts, cycles: options.cycles, cycleBase, result };
        return result;
      } };
  }
  const api = { defaults, validAt, normalize, project, create };
  if (typeof window !== "undefined") window.KlineCustomTimeMarkers = api;
  if (typeof module !== "undefined") module.exports = api;
})();
