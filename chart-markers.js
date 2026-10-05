/* Shared reference-index dates stay independent of stock and intraday visibility. */
"use strict";
window.createChartMarkers = ({ root, request, year, esc, onChange, getMarkerStyle = () => "line", onMarkerStyle = () => {} }) => {
  const storageKey = "kline30.chart-reference-markers.v1";
  const labels = { up: "上涨", down: "下跌", amplitude: "振幅" };
  const defaultThresholds = () => ({ up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 } });
  let settings = { enabled: true, visibility: { indices: true, industries: true }, thresholds: defaultThresholds(), boardIds: null };
  let boards = [], markers = [], controller = null, generation = 0, timer = null, ready = false;
  let markerResult = null, loadingMarkers = false;
  let stockContext = null, automaticSources = true;
  let storageAvailable = true;
  function normalizeSettings(value) {
    if (!value || typeof value.enabled !== "boolean" || !Array.isArray(value.boardIds)
      || value.boardIds.length > 1000 || value.boardIds.some(id => typeof id !== "string")) throw new Error("竖线设置无效。");
    let thresholds = value.thresholds;
    if (thresholds === undefined) {
      if (!Number.isFinite(value.threshold) || value.threshold < 0) throw new Error("竖线设置无效。");
      thresholds = defaultThresholds();
      thresholds.up.value = thresholds.down.value = value.threshold;
    }
    if (!thresholds || Object.keys(thresholds).some(key => !Object.hasOwn(labels, key)) || Object.keys(labels).some(key =>
      typeof thresholds[key]?.enabled !== "boolean" || !Number.isFinite(thresholds[key]?.value) || thresholds[key].value < 0)) throw new Error("竖线筛选条件无效。");
    if (value.visibility !== undefined && (!value.visibility || ["indices", "industries"].some(key => typeof value.visibility[key] !== "boolean"))) throw new Error("竖线显示设置无效。");
    const visibility = value.visibility ? { indices: value.visibility.indices, industries: value.visibility.industries }
      : { indices: value.enabled, industries: value.enabled };
    return { enabled: visibility.indices || visibility.industries, visibility, boardIds: [...new Set(value.boardIds)],
      thresholds: Object.fromEntries(Object.keys(labels).map(key => [key, { ...thresholds[key] }])) };
  }
  function validate(value) {
    const normalized = normalizeSettings(value);
    if (ready && normalized.boardIds.some(id => !boards.some(board => board.id === id))) throw new Error("竖线设置包含已不存在的参考指数，请刷新指数列表。");
  }
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    if (value) { settings = normalizeSettings(value); automaticSources = value.sourceMode === "stock"; }
  } catch { /* Missing or old preferences use defaults. */ }
  root.innerHTML = `<div class="section-heading"><h3>参考指数</h3><label class="marker-toggle"><input class="marker-enabled" type="checkbox"> 显示标记</label></div>
    <label class="indicator-picker">事件标记样式<select class="marker-style" aria-label="参考指数事件标记样式"><option value="triangle">三角</option><option value="line">竖线</option></select></label><p class="section-note">与指标事件、回测买卖点共用样式。</p>
    <p class="section-note">行业：实线 / 实心三角；指数：虚线 / 空心三角。重叠时优先显示行业，提示保留全部来源。</p>
    <p class="marker-source-summary section-note" aria-live="polite"></p>
    <div class="marker-controls"><details class="marker-quick-indices"><summary>常用指数</summary><div class="marker-main-indices"></div></details>
    <details class="marker-index-picker"><summary>更多指数 <span class="marker-index-count">0</span> 个已选</summary>
      <div class="marker-index-filters"><label>指数分类 <select class="marker-index-category" aria-label="竖线指数分类"><option value="all">全部指数</option><option value="沪市指数">沪市指数</option><option value="深市指数">深市指数</option><option value="北证指数">北交所指数</option><option value="行业">行业指数</option><option value="概念">概念指数</option><option value="风格">风格指数</option><option value="地域">地域指数</option></select></label>
      <input class="marker-index-search" type="search" placeholder="指数名称 / 代码 / 拼音 / 首字母" aria-label="搜索竖线参考指数"></div>
      <div class="marker-index-actions"><button class="text-button marker-index-all" type="button">选中筛选结果</button><button class="text-button marker-index-clear" type="button">取消筛选结果</button><button class="text-button marker-index-clear-all" type="button">清空全部</button></div><div class="marker-index-list"></div></details>
    <button class="btn marker-refresh" type="button">刷新指数及标记</button></div>
    <div class="marker-conditions">${Object.entries(labels).map(([key, label]) => `<div><label><input class="marker-trigger-${key}" type="checkbox" aria-label="启用竖线${label}筛选"> ${label}超过</label><input class="marker-threshold-${key}" type="number" min="0" step="any" required aria-label="竖线${label}阈值百分比"><span>%</span></div>`).join("")}</div>
    <p class="marker-status section-note" role="status"></p><details class="marker-issues" hidden><summary>查看日线缺失及异常</summary><ul></ul></details>
    <details class="marker-method section-note"><summary>事件规则与颜色说明</summary><p>涨跌幅 =（当日收盘 − 昨收）/ 昨收 × 100%；振幅 =（当日最高 − 最低）/ 昨收 × 100%。任一所选指数命中任一启用条件即标记，严格超过阈值才触发。涨跌幅达标时红涨绿跌；仅振幅达标时，按来源指数当日涨跌使用橙涨蓝跌，平盘紫色，颜色按振幅越大越深。同日或同一周/月周期多来源优先行业，在该类来源中优先涨跌幅达标来源，再取对应幅度最大者；悬浮K线查看依据与全部来源。区间结束日包含触发日。</p></details>`;
  const el = name => root.querySelector(".marker-" + name);
  const normalize = text => String(text).normalize("NFKC").toLowerCase().replaceAll("ü", "v").replace(/[\s'’\-]+/g, "");
  const chosen = () => new Set(settings.boardIds || []);
  function matchingBoards() {
    const query = normalize(el("index-search").value), category = el("index-category").value;
    const exchange = { "沪市指数": "sh", "深市指数": "sz", "北证指数": "bj" }[category];
    return boards.filter(board => (category === "all" || (exchange
      ? board.exchange === exchange && ["主要指数", "沪市指数", "深市指数", "北证指数"].includes(board.category)
      : board.category === category || (category === "行业" && board.category?.startsWith("行业"))))
      && [board.name, board.code, ...(board.aliases || []), ...(board.searchKeys || [])].some(text => normalize(text).includes(query)));
  }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify({ ...settings, sourceMode: automaticSources ? "stock" : "manual" })); storageAvailable = true; }
    catch { storageAvailable = false; }
  }
  function publish(next) {
    const industries = new Set(boards.filter(board => board.category?.startsWith("行业")).map(board => board.id));
    markers = next.map(marker => ({ ...marker, sources: marker.sources.map(source => ({ ...source,
      sourceType: industries.has(source.boardId) ? "industry" : "index" }))
      .filter(source => settings.visibility[source.sourceType === "industry" ? "industries" : "indices"]) })).filter(marker => marker.sources.length);
    onChange(markers);
  }
  function renderConditions() {
    el("enabled").checked = settings.enabled;
    el("enabled").indeterminate = settings.enabled && !(settings.visibility.indices && settings.visibility.industries);
    for (const [key, condition] of Object.entries(settings.thresholds)) {
      el("trigger-" + key).checked = condition.enabled;
      const input = el("threshold-" + key);
      if (document.activeElement !== input) input.value = condition.value;
      input.disabled = !condition.enabled;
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
    const star = boards.find(board => board.id === "sh:000680") || boards.find(board => board.id === "sh:000688");
    const main = [["上证指数", boards.find(board => board.id === "sh:000001")], ["深证成指", boards.find(board => board.id === "sz:399001")],
      ["创业板", boards.find(board => board.id === "sz:399006")], ["科创板", star], ["北交所", boards.find(board => board.id === "bj:899050")]];
    el("main-indices").innerHTML = main.map(([label, board]) => board
      ? `<label title="${esc(board.name)} ${esc(board.code)}"><input type="checkbox" data-marker-board="${esc(board.id)}" ${selected.has(board.id) ? "checked" : ""}>${label === board.name ? esc(board.name) : label + " · " + esc(board.name)}${board.hasDailyData ? "" : "（缺日线）"}</label>`
      : `<span class="section-note">${label}：目录未找到</span>`).join("");
    el("index-count").textContent = selected.size;
    el("index-list").innerHTML = matchingBoards().map(board => `<label><input type="checkbox" data-marker-board="${esc(board.id)}" ${selected.has(board.id) ? "checked" : ""}><span>${esc(board.name)} <small>${esc(board.code)} · ${esc(board.category)}${board.hasDailyData ? "" : " · 缺日线"}</small></span></label>`).join("") || '<p class="section-note">没有匹配的参考指数。</p>';
  }
  function invalidate() {
    generation++; controller?.abort(); clearTimeout(timer); timer = null;
    markerResult = null; loadingMarkers = false;
    publish([]); el("issues").hidden = true;
  }
  function readThresholds() {
    const thresholds = {};
    for (const [key, condition] of Object.entries(settings.thresholds)) {
      const input = el("threshold-" + key);
      if (condition.enabled && (!input.checkValidity() || !Number.isFinite(input.valueAsNumber))) throw new Error(`请填写非负有限的${labels[key]}阈值。`);
      thresholds[key] = condition.enabled ? condition.value : null;
    }
    if (Object.values(thresholds).every(value => value === null)) throw new Error("至少启用一个竖线筛选条件。");
    return thresholds;
  }
  function renderMarkerStatus() {
    if (!settings.enabled) { el("status").textContent = "竖线已关闭。"; return; }
    if (!markerResult) return;
    const ends = (markerResult.boards || []).filter(board => board.dataEnd).map(board => board.dataEnd).sort();
    const conditions = Object.entries(settings.thresholds).filter(([, condition]) => condition.enabled).map(([key, condition]) => `${labels[key]} > ${condition.value}%`).join(" / ");
    el("status").textContent = `${year}年共 ${markers.length} 个触发日 · ${conditions}${ends.length ? " · 日线截至 " + ends[0] + (ends.at(-1) !== ends[0] ? "—" + ends.at(-1) : "") : ""}${markerResult.issues?.length ? " · " + markerResult.issues.length + " 项日线缺失或异常" : ""}${storageAvailable ? " · 设置已保存" : " · 设置仅在本次打开页面内保留"}`;
  }
  async function load() {
    invalidate();
    if (!settings.enabled) { el("status").textContent = "竖线已关闭。"; return; }
    let thresholds;
    try { thresholds = readThresholds(); } catch (error) { el("status").textContent = error.message; return; }
    if (!ready) return;
    if (!settings.boardIds.length) { el("status").textContent = "请选择至少一个参考指数。"; return; }
    const version = generation;
    controller = new AbortController();
    loadingMarkers = true;
    el("status").textContent = "正在读取参考指数日线…";
    try {
      const result = await request("/api/board-indices/markers", { method: "POST", body: { year: Number(year), boardIds: settings.boardIds, thresholds }, signal: controller.signal });
      if (version !== generation) return;
      if (!Array.isArray(result.markers) || result.markers.some(marker => !/^\d{4}-\d{2}-\d{2}$/.test(marker.date) || !Array.isArray(marker.sources))) throw new Error("竖线日期数据无效。");
      markerResult = result; publish(result.markers); renderMarkerStatus();
      el("issues").hidden = !result.issues?.length;
      el("issues").querySelector("ul").innerHTML = (result.issues || []).map(issue => `<li>${esc(issue.boardName)}${issue.date ? " · " + esc(issue.date) : ""}：${esc(issue.reason)}</li>`).join("");
    } catch (error) { if (version === generation && !error.cancelled) el("status").textContent = settings.enabled ? error.message + "，可点击刷新重试。" : "竖线已关闭。"; }
    finally { if (version === generation) loadingMarkers = false; }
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
      if (stockContext && automaticSources) settings.boardIds = stockBoardIds();
      else if (settings.boardIds === null) settings.boardIds = [];
      else settings.boardIds = settings.boardIds.filter(id => valid.has(id));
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
  el("style").value = getMarkerStyle();
  el("style").addEventListener("change", () => onMarkerStyle(el("style").value));
  el("enabled").addEventListener("change", () => setEnabled(el("enabled").checked));
  for (const key of Object.keys(labels)) {
    el("trigger-" + key).addEventListener("change", () => {
      settings.thresholds[key].enabled = el("trigger-" + key).checked;
      save(); renderConditions(); load();
    });
    el("threshold-" + key).addEventListener("input", () => {
      invalidate();
      const input = el("threshold-" + key), value = input.valueAsNumber;
      if (!input.checkValidity() || !Number.isFinite(value) || value < 0) { el("status").textContent = `请填写非负有限的${labels[key]}阈值。`; return; }
      settings.thresholds[key].value = value; save();
      el("status").textContent = "正在更新竖线…";
      timer = setTimeout(load, 250);
    });
  }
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
  return { getSettings: () => normalizeSettings({ ...settings, boardIds: settings.boardIds || [] }), validateSettings: validate, setStockContext, setVisibility,
    syncMarkerStyle() { el("style").value = getMarkerStyle(); },
    async restoreSettings(value) {
      validate(value); settings = normalizeSettings(value); automaticSources = false; save();
      for (const [key, condition] of Object.entries(settings.thresholds)) el("threshold-" + key).value = condition.value;
      renderChoices(); await load();
    } };
};
