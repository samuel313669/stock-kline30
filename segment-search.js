"use strict";
window.createSegmentSearch = ({ root, request, getContext, onApply, esc }) => {
  const keys = ["up", "down", "amplitude"], labels = { up: "上涨", down: "下跌", amplitude: "振幅" };
  const storageKey = "kline30.segment-search.v1", preferences = new Map();
  let boardId = "", epoch = 0, jobId = null, timer = null, running = false, result = null, storageAvailable = true;
  let pollController = null;
  const defaults = () => ({ validation: "holdout70", ranges: { up: { min: .5, max: 5, step: .5 }, down: { min: .5, max: 5, step: .5 }, amplitude: { min: 1, max: 8, step: .5 } }, horizon: 6, minSamples: 5 });
  function normalize(value) {
    const settings = defaults();
    for (const k of keys) for (const field of ["min", "max", "step"]) {
      const v = value?.ranges?.[k]?.[field];
      if (typeof v === "number" && Number.isFinite(v) && (field === "step" ? v > 0 : v >= 0)) settings.ranges[k][field] = v;
    }
    for (const k of keys) if (settings.ranges[k].min > settings.ranges[k].max) settings.ranges[k] = defaults().ranges[k];
    if ([1, 3, 6, 10].includes(value?.horizon)) settings.horizon = value.horizon;
    if (Number.isInteger(value?.minSamples) && value.minSamples >= 1 && value.minSamples <= 366) settings.minSamples = value.minSamples;
    if (["none", "holdout70"].includes(value?.validation)) settings.validation = value.validation;
    return settings;
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) for (const [id, value] of Object.entries(saved)) {
      if (/^(sh|sz|bj):[0-9]{6}$/.test(id)) preferences.set(id, normalize(value));
    }
  } catch (error) { storageAvailable = error instanceof SyntaxError; }
  root.innerHTML = `<summary>寻找最佳参数 · 指数触发后表现</summary><div class="search-settings">
    <p class="section-note">沿用当前统计日期范围，探索上涨、下跌、振幅的全部7种非空启用组合。验证模式只用较早70%交易日搜索和排名，后30%独立评估；验证收益不参与参数选择。</p>
    <div class="search-range-grid">${keys.map(k => `<fieldset><legend>${labels[k]}阈值 / %</legend>${[["min", "最小值"], ["max", "最大值"], ["step", "步长"]].map(([f, label]) => `<label>${label}<input data-search-range="${k}:${f}" aria-label="${labels[k]}搜索${label}" type="number" min="0" step="any" required></label>`).join("")}</fieldset>`).join("")}</div>
    <div class="search-actions"><label>验证方式<select class="search-validation" aria-label="参数验证方式"><option value="holdout70">前70%搜索 / 后30%验证</option><option value="none">全部历史样本</option></select></label><label>排名周期<select class="search-horizon" aria-label="参数搜索排名周期">${[1, 3, 6, 10].map(h => `<option value="${h}">${h}个交易日</option>`).join("")}</select></label><label>最少有效触发<input class="search-minimum" aria-label="搜索最少有效触发样本" type="number" min="1" max="366" step="1" required></label><button class="btn search-start" type="button">开始搜索</button><button class="btn search-cancel" type="button" hidden>取消搜索</button></div>
    <p class="search-storage section-note"></p><p class="search-status" role="status" aria-live="polite">请选择参考指数后开始搜索。</p><progress class="search-progress" max="1" value="0" aria-label="参数搜索进度" hidden></progress>
    <div class="search-results" hidden><p class="search-result-note section-note"></p><div class="table-scroll search-result-scroll" tabindex="0" aria-label="最佳参数候选，可横向滚动"><table><thead><tr><th>候选</th><th>上涨阈值</th><th>下跌阈值</th><th>振幅阈值</th><th>分段 / 触发</th>${[1, 3, 6, 10].map(h => `<th>${h}日均涨跌 / 上涨比例 / 样本</th>`).join("")}<th>操作</th></tr></thead><tbody class="search-rows"></tbody></table></div><details class="search-issues" hidden><summary>无法判断触发的日期</summary><ul></ul></details></div>
    <p class="section-note">超过阈值才触发，同日多个条件只计一次；相同触发日期的组合合并。后续收益以触发日收盘为基准，可延伸到所选区间之外，仅使用今年已收盘数据；缺失或未满期样本剔除，各周期分别计数，观察窗口可重叠。验证模式要求收益窗口完整落在所属区间，跨分界和区间末尾的观察剔除；重复尝试验证区间也可能影响研究判断。</p></div>`;
  const el = name => root.querySelector(".search-" + name);
  const input = (k, field) => root.querySelector(`[data-search-range="${k}:${field}"]`);
  const pct = v => v === null ? "—" : (v > 0 ? "+" : "") + v.toFixed(2) + "%";
  const tone = v => v > 0 ? "up" : v < 0 ? "down" : "";
  function storageNote() { el("storage").textContent = storageAvailable ? "搜索设置按参考指数保存在当前浏览器；最多50,000组，展示前20种不同触发日期的结果。" : "浏览器无法保存，搜索设置仅在本次页面内记忆。"; }
  function restore() {
    const setting = normalize(preferences.get(boardId));
    for (const k of keys) for (const f of ["min", "max", "step"]) input(k, f).value = setting.ranges[k][f];
    el("validation").value = setting.validation;
    el("horizon").value = setting.horizon;
    el("minimum").value = setting.minSamples;
    storageNote();
  }
  function readSettings() {
    const ranges = {};
    let combinations = 1;
    for (const k of keys) {
      ranges[k] = {};
      for (const f of ["min", "max", "step"]) {
        const field = input(k, f), value = field.valueAsNumber;
        if (!field.checkValidity() || !Number.isFinite(value) || value < 0) throw new Error("请填写非负有限搜索范围。");
        ranges[k][f] = value;
      }
      const { min, max, step } = ranges[k];
      if (min > max || step <= 0) throw new Error("最小值不能大于最大值，步长必须大于0。");
      combinations *= Math.floor((max - min) / step + 1e-9) + 2;
    }
    if (combinations - 1 > 50000) throw new Error("组合超过50,000组，请扩大步长或缩小范围。");
    if (!el("minimum").checkValidity()) throw new Error("最少有效样本须为1至366的整数。");
    return { ranges, validation: el("validation").value, horizon: Number(el("horizon").value), minSamples: el("minimum").valueAsNumber };
  }
  function saveDraft() {
    if (!boardId) return;
    const value = normalize(preferences.get(boardId));
    for (const k of keys) for (const f of ["min", "max", "step"]) {
      const v = input(k, f).valueAsNumber;
      if (Number.isFinite(v) && (f === "step" ? v > 0 : v >= 0)) value.ranges[k][f] = v;
    }
    for (const k of keys) if (value.ranges[k].min > value.ranges[k].max) value.ranges[k] = normalize(preferences.get(boardId)).ranges[k];
    value.validation = el("validation").value;
    value.horizon = Number(el("horizon").value);
    if (el("minimum").checkValidity()) value.minSamples = el("minimum").valueAsNumber;
    preferences.set(boardId, value);
    try { localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(preferences))); storageAvailable = true; } catch { storageAvailable = false; }
    storageNote();
  }
  function cancelRemote(id) { if (id) request(`/api/market-stats/segment-search/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }).catch(() => {}); }
  function invalidate(message = "条件已变化，请重新开始搜索。") {
    pollController?.abort();
    epoch++;
    clearTimeout(timer);
    if (running) cancelRemote(jobId);
    jobId = null; running = false; result = null;
    el("results").hidden = true;
    el("cancel").hidden = el("progress").hidden = true;
    el("start").disabled = false;
    el("status").textContent = message;
  }
  function render(job) {
    result = job;
    const data = job.result;
    el("results").hidden = false;
    el("result-note").textContent = `${job.board.name} ${job.board.code} · ${data.start} — ${data.end} · ${data.horizon}日${data.validation === "holdout70" ? "训练" : "历史"}平均涨跌幅排名 · ${data.combinations}组参数 / ${data.uniqueTriggers}种触发日期 / ${data.eligibleCombinations}种满足样本要求${data.validationRange ? " · 搜索 " + data.trainingRange.start + "—" + data.trainingRange.end + "；验证 " + data.validationRange.start + "—" + data.validationRange.end : ""}`;
    const rowHTML = (row, index) => `<tr${index < 0 ? ' class="search-baseline"' : ""}><th>${index < 0 ? "搜索时参数" : index + 1}</th>${keys.map(k => `<td>${row.thresholds[k] === null ? "关闭" : esc(row.thresholds[k]) + "%"}</td>`).join("")}<td>${row.segmentCount} / ${row.triggerCount}</td>${[1, 3, 6, 10].map(h => {
      const metric = row.metrics[String(h)];
      const validationMetric = row.validationMetrics?.[String(h)];
      return `<td class="${h === data.horizon ? "search-scored" : ""}" title="排除缺失或未满期 ${metric.excluded} 次"><span class="${tone(metric.avgReturn)}">${pct(metric.avgReturn)}</span> / ${metric.upRate === null ? "—" : metric.upRate.toFixed(2) + "%"} / ${metric.count}${validationMetric ? `<small class="validation-metric">验证 ${pct(validationMetric.avgReturn)} / ${validationMetric.upRate === null ? "—" : validationMetric.upRate.toFixed(2) + "%"} / ${validationMetric.count}次</small>` : ""}</td>`;
    }).join("")}<td>${index < 0 ? row.eligible ? "对照" : "样本不足" : `<button type="button" class="btn" data-search-apply="${index}">应用</button>`}</td></tr><tr class="search-detail-row"><td colspan="10"><details><summary>收益分布与邻近参数</summary><p>邻近参数：${row.stability?.count || 0}组有效，排名周期均值范围 ${pct(row.stability?.minScore ?? null)} — ${pct(row.stability?.maxScore ?? null)}。</p><div class="search-distributions">${[1, 3, 6, 10].map(h => [ [data.validation === "holdout70" ? "搜索" : "历史", row.metrics[String(h)]], ...(row.validationMetrics ? [["验证", row.validationMetrics[String(h)]]] : []) ].map(([label, metric]) => `<p>${h}日${label} · 中位 ${pct(metric.medianReturn ?? null)} · P10 ${pct(metric.p10Return ?? null)} · P90 ${pct(metric.p90Return ?? null)} · 最差 ${pct(metric.worstReturn ?? null)} · 排除 ${metric.excluded}（跨界${metric.excludedReasons?.boundary || 0} / 未满期${metric.excludedReasons?.unfinished || 0} / 缺失${metric.excludedReasons?.missing || 0}）</p>`).join("")).join("")}</div></details></td></tr>`;
    el("rows").innerHTML = (data.baseline ? rowHTML(data.baseline, -1) : "") + data.candidates.map(rowHTML).join("");
    el("issues").hidden = !data.issues.length;
    el("issues").querySelector("ul").innerHTML = data.issues.map(r => `<li>${esc(r.date)}：${esc(r.reason)}</li>`).join("");
    el("status").textContent = data.notice || `搜索完成，展示${data.candidates.length}个候选；点击应用后生成分段。`;
  }
  async function check(id, version) {
    pollController?.abort(); pollController = new AbortController();
    try {
      const job = await request(`/api/market-stats/segment-search/jobs/${encodeURIComponent(id)}`, { signal: pollController.signal });
      if (version !== epoch) return;
      el("progress").max = Math.max(1, job.total);
      el("progress").value = job.processed;
      el("status").textContent = `${job.phase} · ${job.processed} / ${job.total}`;
      if (job.status === "complete") {
        running = false;
        el("start").disabled = false;
        el("cancel").hidden = el("progress").hidden = true;
        render(job);
      } else if (job.status === "running") timer = setTimeout(() => check(id, version), 500);
      else throw new Error(job.error || "搜索已取消，可重新开始。");
    } catch (error) { if (version === epoch && !error.cancelled) invalidate(error.message); }
  }
  async function start() {
    let payload;
    try { payload = { ...getContext(), ...readSettings() }; } catch (error) { el("status").textContent = error.message; return; }
    saveDraft();
    invalidate("正在创建搜索任务…");
    const version = epoch;
    running = true;
    el("start").disabled = true;
    el("cancel").hidden = el("progress").hidden = false;
    el("progress").value = 0;
    try {
      const job = await request("/api/market-stats/segment-search/jobs", { method: "POST", body: payload });
      if (version !== epoch) { cancelRemote(job.id); return; }
      jobId = job.id;
      await check(job.id, version);
    } catch (error) { if (version === epoch && !error.cancelled) invalidate(error.message); }
  }
  root.addEventListener("input", event => {
    if (!event.target.matches("input, select")) return;
    saveDraft();
    invalidate();
  });
  el("start").addEventListener("click", start);
  el("cancel").addEventListener("click", () => invalidate("搜索已取消。"));
  el("rows").addEventListener("click", async event => {
    const button = event.target.closest("[data-search-apply]");
    if (!button || !result) return;
    const current = result, version = epoch, index = Number(button.dataset.searchApply);
    const candidate = current.result.candidates[index];
    if (!candidate) return;
    for (const control of el("rows").querySelectorAll("button")) control.disabled = true;
    try {
      const fresh = await request(`/api/market-stats/segment-search/jobs/${encodeURIComponent(current.id)}`);
      if (version !== epoch) return;
      if (fresh.status !== "complete") throw new Error(fresh.error || "候选已失效，请重新搜索。");
      const applied = await onApply(candidate.thresholds, { version: fresh.version, boardSignature: fresh.boardSignature });
      if (version === epoch) el("status").textContent = applied ? `已应用候选${index + 1}，参数已保存到${fresh.board.name}。` : "分段尚未生成，请查看分段状态后重试。";
    } catch (error) { if (version === epoch && !error.cancelled) invalidate(error.message); }
    finally { if (version === epoch) for (const control of el("rows").querySelectorAll("button")) control.disabled = false; }
  });
  restore();
  return { invalidate, getSettings: () => readSettings(), restoreSettings(value) { if (boardId) preferences.set(boardId, normalize(value)); restore(); saveDraft(); }, setBoard(id) { if (id === boardId) return; boardId = id; invalidate("已切换参考指数，请开始搜索。"); restore(); }, open() { root.open = true; el("start").focus(); } };
};
