/* Shared reference-index dates stay independent of stock and intraday visibility. */
"use strict";
window.createChartMarkers = ({ root, request, year, esc, onChange }) => {
  const storageKey = "kline30.chart-reference-markers.v1";
  let settings = { enabled: true, threshold: 5, boardIds: null };
  let boards = [], markers = [], controller = null, generation = 0, timer = null, ready = false;
  let storageAvailable = true;
  function validate(value) {
    if (!value || typeof value.enabled !== "boolean" || !Number.isFinite(value.threshold) || value.threshold < 0
      || !Array.isArray(value.boardIds) || value.boardIds.length > 1000 || value.boardIds.some(id => typeof id !== "string")) throw new Error("竖线设置无效。");
  }
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    if (value) { validate(value); settings = value; }
  } catch { /* Missing or old preferences use defaults. */ }
  root.innerHTML = `<div class="section-heading"><h3>参考指数触发日竖线</h3><label class="marker-toggle"><input class="marker-enabled" type="checkbox"> 显示竖线</label></div>
    <div class="marker-controls"><div class="marker-main-indices"></div><label>单日涨跌幅绝对值超过 <input class="marker-threshold" type="number" min="0" step="any" required aria-label="竖线涨跌幅阈值百分比"> %</label><button class="btn marker-refresh" type="button">刷新指数及竖线</button>
    <details class="marker-industry-picker"><summary>行业指数 <span class="marker-industry-count">0</span></summary><input class="marker-industry-search" type="search" placeholder="行业名称 / 拼音 / 首字母" aria-label="搜索竖线行业指数"><div class="marker-industry-actions"><button class="text-button marker-industry-all" type="button">选中搜索结果</button><button class="text-button marker-industry-clear" type="button">清空行业</button></div><div class="marker-industry-list"></div></details></div>
    <p class="marker-status section-note" role="status"></p><details class="marker-issues" hidden><summary>查看日线缺失及异常</summary><ul></ul></details>
    <p class="marker-method section-note">任一所选指数的单日涨跌幅严格超过阈值即标线，等于阈值不触发。科创板默认使用科创综指；行业可多选。同一天多指数合并，悬浮K线查看来源；区间结束日包含触发日。</p>`;
  const el = name => root.querySelector(".marker-" + name);
  const normalize = text => String(text).normalize("NFKC").toLowerCase().replace(/[\s'’\-]+/g, "");
  const isIndustry = board => board.category?.startsWith("行业");
  const chosen = () => new Set(settings.boardIds || []);
  function matchingIndustries() {
    const query = normalize(el("industry-search").value);
    return boards.filter(board => isIndustry(board) && [board.name, board.code, ...(board.searchKeys || [])].some(text => normalize(text).includes(query)));
  }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); storageAvailable = true; }
    catch { storageAvailable = false; }
  }
  function publish(next) { markers = next; onChange(markers); }
  function renderChoices() {
    el("enabled").checked = settings.enabled;
    if (document.activeElement !== el("threshold")) el("threshold").value = settings.threshold;
    const selected = chosen();
    const star = boards.find(board => board.id === "sh:000680") || boards.find(board => board.id === "sh:000688");
    const main = [["创业板", boards.find(board => board.id === "sz:399006")], ["科创板", star]];
    el("main-indices").innerHTML = main.map(([label, board]) => board
      ? `<label title="${esc(board.name)} ${esc(board.code)}"><input type="checkbox" data-marker-board="${esc(board.id)}" ${selected.has(board.id) ? "checked" : ""}>${label} · ${esc(board.name)}${board.hasDailyData ? "" : "（缺日线）"}</label>`
      : `<span class="section-note">${label}：目录未找到</span>`).join("");
    el("industry-count").textContent = boards.filter(board => isIndustry(board) && selected.has(board.id)).length;
    el("industry-list").innerHTML = matchingIndustries().map(board => `<label><input type="checkbox" data-marker-board="${esc(board.id)}" ${selected.has(board.id) ? "checked" : ""}><span>${esc(board.name)} <small>${esc(board.code)} · ${esc(board.category)}${board.hasDailyData ? "" : " · 缺日线"}</small></span></label>`).join("") || '<p class="section-note">没有匹配的行业指数。</p>';
  }
  function invalidate() {
    generation++; controller?.abort(); clearTimeout(timer); timer = null;
    publish([]); el("issues").hidden = true;
  }
  async function load() {
    invalidate();
    if (!settings.enabled) { el("status").textContent = "竖线已关闭。"; return; }
    if (!el("threshold").checkValidity() || !Number.isFinite(el("threshold").valueAsNumber)) { el("status").textContent = "请填写非负有限的涨跌幅阈值。"; return; }
    if (!ready) return;
    if (!settings.boardIds.length) { el("status").textContent = "请选择创业板、科创板或行业指数。"; return; }
    const version = generation;
    controller = new AbortController();
    el("status").textContent = "正在读取参考指数日线…";
    try {
      const result = await request("/api/board-indices/markers", { method: "POST", body: { year: Number(year), boardIds: settings.boardIds, threshold: settings.threshold }, signal: controller.signal });
      if (version !== generation) return;
      if (!Array.isArray(result.markers) || result.markers.some(marker => !/^\d{4}-\d{2}-\d{2}$/.test(marker.date) || !Array.isArray(marker.sources))) throw new Error("竖线日期数据无效。");
      publish(result.markers);
      const ends = (result.boards || []).filter(board => board.dataEnd).map(board => board.dataEnd).sort();
      el("status").textContent = `${year}年共 ${markers.length} 个触发日 · 阈值 > ±${settings.threshold}%${ends.length ? " · 日线截至 " + ends[0] + (ends.at(-1) !== ends[0] ? "—" + ends.at(-1) : "") : ""}${result.issues?.length ? " · " + result.issues.length + " 项日线缺失或异常" : ""}${storageAvailable ? " · 设置已保存" : " · 设置仅在本次打开页面内保留"}`;
      el("issues").hidden = !result.issues?.length;
      el("issues").querySelector("ul").innerHTML = (result.issues || []).map(issue => `<li>${esc(issue.boardName)}${issue.date ? " · " + esc(issue.date) : ""}：${esc(issue.reason)}</li>`).join("");
    } catch (error) { if (version === generation && !error.cancelled) el("status").textContent = error.message + "，可点击刷新重试。"; }
  }
  async function loadCatalog() {
    invalidate(); ready = false;
    el("status").textContent = "正在读取竖线参考指数…";
    el("refresh").disabled = true;
    try {
      const result = await request("/api/board-indices");
      if (!Array.isArray(result.indices)) throw new Error("参考指数目录无效。");
      boards = result.indices;
      const valid = new Set(boards.map(board => board.id));
      if (settings.boardIds === null) settings.boardIds = ["sz:399006", valid.has("sh:000680") ? "sh:000680" : "sh:000688"].filter(id => valid.has(id));
      else settings.boardIds = settings.boardIds.filter(id => valid.has(id));
      ready = true; save(); renderChoices(); await load();
    } catch (error) { el("status").textContent = error.message + "，可点击刷新指数及竖线重试。"; }
    finally { el("refresh").disabled = false; }
  }
  function changeSelection(selected) {
    settings.boardIds = [...selected]; save(); renderChoices(); load();
  }
  root.addEventListener("change", event => {
    const id = event.target.dataset.markerBoard;
    if (!id) return;
    const selected = chosen(); if (event.target.checked) selected.add(id); else selected.delete(id);
    changeSelection(selected);
  });
  el("enabled").addEventListener("change", () => { settings.enabled = el("enabled").checked; save(); load(); });
  el("threshold").addEventListener("input", () => {
    invalidate();
    const input = el("threshold"), value = input.valueAsNumber;
    if (!input.checkValidity() || !Number.isFinite(value) || value < 0) { el("status").textContent = "请填写非负有限的涨跌幅阈值。"; return; }
    settings.threshold = value; save();
    el("status").textContent = "正在更新竖线…";
    timer = setTimeout(load, 250);
  });
  el("industry-search").addEventListener("input", renderChoices);
  el("industry-all").addEventListener("click", () => changeSelection(new Set([...chosen(), ...matchingIndustries().map(board => board.id)])));
  el("industry-clear").addEventListener("click", () => changeSelection(new Set((settings.boardIds || []).filter(id => !boards.find(board => board.id === id && isIndustry(board))))));
  el("refresh").addEventListener("click", loadCatalog);
  renderChoices(); loadCatalog();
  return { getSettings: () => ({ ...settings, boardIds: [...(settings.boardIds || [])] }), validateSettings: validate,
    async restoreSettings(value) { validate(value); settings = { ...value, boardIds: [...value.boardIds] }; save(); el("threshold").value = settings.threshold; renderChoices(); await load(); } };
};
