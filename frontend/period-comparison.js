/* Independent date comparison; changing a ranking never changes these ranges. */
"use strict";
window.createPeriodComparison = ({ root, request, getScope, onStale, esc, year, today, fields, format, periodData }) => {
  const metrics = [["stocks", "参与股票"], ...fields];
  const rates = new Set(["upRate", "avgReturn", "avgAmplitude"]);
  let ready = false, generation = 0, timer = null, initialized = false, edited = false;
  let dirty = true, hasCompared = false, segments = [];
  let boardId = null;
  const periodView = window.periodStatsView;
  const overallFields = metrics.map(([key, label]) => [key, ["up", "down", "flat"].includes(key) ? label + "K线" : key === "stocks" ? "参与股票（去重）" : label]);
  root.innerHTML = `
    <div class="section-heading"><div><h3>两个时间段对比</h3><p class="section-note">相同股票范围 · 整段概览与8个时段 · 差值统一为 B − A</p></div></div>
    <div class="comparison-ranges">${["a", "b"].map(key => `<fieldset><legend>时间段 ${key.toUpperCase()} <kbd aria-hidden="true">Alt+${key.toUpperCase()}</kbd></legend><div class="stats-filters">
      <label class="comparison-source">选择分段<select id="compare-${key}-segment"><option value="">自定义日期</option></select></label>
      <label>开始日期<input id="compare-${key}-start" type="date" min="${year}-01-01" max="${today}" aria-keyshortcuts="Alt+${key.toUpperCase()}" required></label>
      <label>结束日期<input id="compare-${key}-end" type="date" min="${year}-01-01" max="${today}" required></label>
    </div></fieldset>`).join("")}</div>
    <div class="comparison-actions"><button id="compare-run" type="button" class="btn" aria-keyshortcuts="Alt+C" title="比较 A / B（Alt+C）" disabled><span id="compare-run-label">比较 A / B</span> <kbd aria-hidden="true">Alt+C</kbd></button><button id="compare-swap" type="button" class="btn" aria-keyshortcuts="Alt+X" title="交换 A / B（Alt+X）">交换 A / B <kbd aria-hidden="true">Alt+X</kbd></button><span class="section-note">Alt+A / Alt+B 定位区间；编辑后按 Esc 退出，再按 Alt+C 比较。日期限今年，包含首尾。</span></div>
    <p id="compare-status" class="stats-padding section-note" role="status" aria-live="polite">请等待全市场统计准备完成。</p>
    <div id="compare-output" hidden><div id="compare-periods" class="comparison-periods"></div>
      <div id="compare-overall"></div><p id="compare-period-status" class="stats-padding section-note" role="status"></p>
      <p class="stats-padding section-note">每个时段依次显示 A、B、Δ。比例差值单位为百分点，成交量单位为股；样本数、总量受区间长度影响。缺样本的均值及其差值显示“—”。</p>
      <div class="table-scroll" tabindex="0" aria-label="A与B时间段对比，可横向滚动"><table class="market-table comparison-table"><thead><tr><th scope="col">时段</th><th scope="col">区间</th>${metrics.map(([, label]) => `<th scope="col">${label}</th>`).join("")}</tr></thead></table></div>
    </div>`;
  let requestController = null, appliedQuery = null, lastResult = null, exportController = null;
  const el = name => root.querySelector("#compare-" + name);
  const message = text => { el("status").textContent = text; };
  const getRange = key => ({ start: el(key + "-start").value, end: el(key + "-end").value });
  function setRange(key, range) {
    el(key + "-start").value = range.start;
    el(key + "-end").value = range.end;
    el(key + "-segment").value = segments.find(s => s.start === range.start && s.end === range.end)?.id || "";
  }
  const exportButton = document.createElement("button");
  exportButton.type = "button"; exportButton.className = "btn export-button";
  exportButton.textContent = "导出对比"; exportButton.disabled = true;
  el("run").parentElement.appendChild(exportButton);
  exportButton.addEventListener("click", async () => {
    if (!lastResult || dirty || el("output").hidden) return;
    exportController?.abort(); exportController = new AbortController();
    const token = generation; exportButton.disabled = true;
    try { await window.KlineExports.download(request, "comparison", { ...appliedQuery, version: lastResult.version,
      ...(lastResult.referenceIndex ? { boardSignature: lastResult.referenceIndex.dailySignature } : {}),
      ...(lastResult.periodStats ? { periodVersion: lastResult.periodStats.periodVersion } : {}) }, exportController.signal); if (token === generation) message("对比结果已导出。"); }
    catch (error) { if (token === generation && !error.cancelled) message(error.message); }
    finally { if (token === generation) exportButton.disabled = false; }
  });
  function cancel(text) {
    exportController?.abort(); exportButton.disabled = true;
    requestController?.abort();
    generation++;
    clearTimeout(timer);
    root.setAttribute("aria-busy", "false");
    el("output").hidden = true;
    el("run").disabled = !ready;
    el("run-label").textContent = "比较 A / B";
    if (text) message(text);
  }
  function changed() {
    edited = dirty = true;
    cancel("日期尚未应用，请点击“比较 A / B”。");
  }
  function delta(key, value) {
    if (value === null) return "—";
    const absolute = Math.abs(value), prefix = value > 0 ? "+" : value < 0 ? "−" : "";
    return prefix + (rates.has(key) ? absolute.toFixed(2) + "百分点" : format(key, absolute));
  }
  function render(data, scopeLabel) {
    lastResult = data; exportButton.disabled = false;
    renderOverall(data);
    el("periods").innerHTML = ["a", "b"].map(key => {
      const p = data[key], c = p.coverage;
      return `<div><strong>${key.toUpperCase()} · ${p.start} — ${p.end}</strong><p>共同日历 ${p.tradingDays} 个交易日 · 参与 ${c.participating.toLocaleString("zh-CN")} / ${data.scopeTotal.toLocaleString("zh-CN")} 只 · 无样本 ${c.noSamples.toLocaleString("zh-CN")} 只</p></div>`;
    }).join("");
    const table = root.querySelector(".comparison-table");
    for (const body of [...table.tBodies]) body.remove();
    for (let i = 0; i < data.a.summary.length; i++) {
      const body = table.createTBody();
      body.dataset.comparisonSlot = data.a.summary[i].slot;
      body.innerHTML = [data.a.summary[i], data.b.summary[i], data.difference[i]].map((row, j) => `<tr class="${j === 2 ? "comparison-difference" : ""}">${j === 0 ? `<th scope="rowgroup" rowspan="3">${row.slot}</th>` : ""}<th scope="row">${["A", "B", "Δ B−A"][j]}</th>${metrics.map(([key]) => {
        const value = row[key], color = key === "avgReturn" && value !== null ? value > 0 ? "up" : value < 0 ? "down" : "" : "";
        return `<td data-metric="${key}" class="${color}" title="${esc(value ?? "无样本")}${j === 2 && rates.has(key) && value !== null ? "百分点" : ""}">${j === 2 ? delta(key, value) : format(key, value)}</td>`;
      }).join("")}</tr>`).join("");
    }
    const overlap = data.a.start <= data.b.end && data.b.start <= data.a.end;
    message(`${scopeLabel} · ${data.scopeTotal.toLocaleString("zh-CN")}只 · 对比已完成${overlap ? " · 两段日期有重叠，重叠样本分别计入各段" : ""}。`);
    el("output").hidden = false;
  }
  function renderOverall(data) {
    const p = data.periodStats;
    let html = periodView.compare("股票整段表现 · 每只完整覆盖股票等权", p?.a.summary, p?.b.summary, p?.difference, periodView.summaryFields);
    if (p) html += `<p class="stats-padding section-note">A：完整覆盖 ${p.a.summary.stocks} / ${p.a.summary.scopeTotal} 只，排除 ${p.a.excluded} 只；B：完整覆盖 ${p.b.summary.stocks} / ${p.b.summary.scopeTotal} 只，排除 ${p.b.excluded} 只。两段分别按完整覆盖统计，参与股票可能不同。首日前收盘至末日收盘，含隔夜收益；按 Tushare 因子复权。</p>`;
    if (data.referenceIndex) {
      html += periodView.compare(esc(data.referenceIndex.name) + " · 指数整段表现", data.a.indexStats, data.b.indexStats, data.indexDifference, periodView.indexFields);
      for (const key of ["a", "b"]) if (data[key].indexStats?.reason) html += `<p class="stats-padding section-note">${key.toUpperCase()}：${esc(data[key].indexStats.reason)}</p>`;
    }
    if (data.indexError) html += `<p class="stats-padding section-note">参考指数：${esc(data.indexError)}</p>`;
    html += periodView.compare("区间30分钟K线合计 · 每根有效K线等权", data.a.overallSummary, data.b.overallSummary, data.overallDifference, overallFields);
    el("overall").innerHTML = html;
    el("period-status").textContent = p ? (p.warnings || []).join(" ") : "整段股票统计正在准备，指数与分钟统计已显示。";
  }
  async function completeOverall(data, payload, version) {
    try {
      const periodVersion = await periodData.prepare(data.version);
      if (version !== generation) return;
      const response = await request("/api/market-stats/compare", { method: "POST", signal: requestController.signal, body: { ...payload, version: data.version, periodVersion } });
      if (version !== generation) return;
      lastResult = response;
      renderOverall(response);
    } catch (error) {
      if (version !== generation || error.cancelled) return;
      el("period-status").textContent = error.message + " 可点击“重试区间统计”。";
      if (error.status === 409) onStale();
    }
  }
  async function run() {
    if (!ready) { message("请等待全市场统计准备完成。"); return; }
    const a = getRange("a"), b = getRange("b");
    for (const [key, range] of [["a", a], ["b", b]]) {
      if (!el(key + "-start").checkValidity() || !el(key + "-end").checkValidity() || range.start > range.end) {
        cancel(`时间段 ${key.toUpperCase()}：请选择今年以内、截至今天且起止顺序正确的日期。`);
        dirty = true;
        return;
      }
    }
    cancel();
    requestController = new AbortController();
    const version = generation, scope = getScope();
    edited = hasCompared = true;
    dirty = false;
    root.setAttribute("aria-busy", "true");
    el("run").disabled = true;
    el("run-label").textContent = "正在比较…";
    message("正在计算两个时间段，请稍候…");
    try {
      const payload = { a, b, codes: scope.codes, includePeriodStats: true, boardId };
      appliedQuery = payload;
      const data = await request("/api/market-stats/compare", { method: "POST", body: payload, signal: requestController.signal });
      if (version !== generation) return;
      render(data, scope.label);
      if (data.periodStatus === "pending") completeOverall(data, payload, version);
    } catch (error) {
      if (version !== generation || error.cancelled) return;
      dirty = true;
      message(error.message + " 可点击“比较 A / B”重试。");
      if (error.status === 409) onStale();
    } finally {
      if (version === generation) {
        root.setAttribute("aria-busy", "false");
        el("run").disabled = !ready;
        el("run-label").textContent = "比较 A / B";
      }
    }
  }
  for (const key of ["a", "b"]) {
    el(key + "-segment").addEventListener("change", () => {
      const segment = segments.find(s => s.id === el(key + "-segment").value);
      if (segment) setRange(key, segment);
      changed();
    });
    for (const bound of ["start", "end"]) el(key + "-" + bound).addEventListener("input", () => {
      el(key + "-segment").value = "";
      changed();
    });
  }
  el("run").addEventListener("click", run);
  el("swap").addEventListener("click", () => {
    const a = getRange("a"), b = getRange("b"), repeat = hasCompared && !dirty;
    setRange("a", b); setRange("b", a); changed();
    if (repeat && ready) run();
  });
  return {
    captureState(requireApplied = false) {
      if (requireApplied && edited && (dirty || root.getAttribute("aria-busy") === "true")) throw new Error("对比日期尚未应用，请先比较A/B后保存。");
      return { a: getRange("a"), b: getRange("b"), compared: hasCompared && !dirty };
    },
    restoreState(value) {
      cancel(); initialized = edited = true;
      if (value.a) setRange("a", value.a); if (value.b) setRange("b", value.b);
      hasCompared = Boolean(value.compared); dirty = !hasCompared;
    },
    reloadOverall() { if (ready && hasCompared && !dirty) run(); },
    shortcut(key) {
      if (key === "a" || key === "b") {
        el(key + (segments.length ? "-segment" : "-start")).focus();
        return true;
      }
      if (key === "c" || key === "x") {
        const button = el(key === "c" ? "run" : "swap");
        if (!button.disabled) {
          root.scrollIntoView({ block: "start" });
          button.click();
        }
        return true;
      }
      return false;
    },
    exitEditor(target) {
      if (!root.contains(target) || !target.matches("input, select")) return false;
      root.tabIndex = -1;
      root.focus({ preventScroll: true });
      return true;
    },
    setReady(value) {
      ready = value;
      cancel(value ? "选择两个时间段，点击“比较 A / B”。" : "请等待全市场统计准备完成。");
      if (ready && hasCompared && !dirty) run();
    },
    seedRange(range) {
      if (initialized || edited) return;
      const start = Date.parse(range.start + "T00:00:00Z"), end = Date.parse(range.end + "T00:00:00Z"), day = 86400000;
      const middle = start + Math.floor((end - start) / day / 2) * day;
      setRange("a", { start: range.start, end: new Date(middle).toISOString().slice(0, 10) });
      setRange("b", { start: new Date(Math.min(end, middle + day)).toISOString().slice(0, 10), end: range.end });
      initialized = true;
      message("已将当前日期范围分为前后两段，可修改日期后点击“比较 A / B”。");
    },
    setSegments(data) {
      const previousBoard = boardId;
      boardId = data?.board?.id || null;
      segments = data?.segments || [];
      for (const key of ["a", "b"]) {
        const range = getRange(key);
        el(key + "-segment").innerHTML = '<option value="">自定义日期</option>' + segments.map(s => `<option value="${esc(s.id)}">第${s.number}段 · ${s.start} — ${s.end}</option>`).join("");
        el(key + (segments.length ? "-start" : "-segment")).removeAttribute("aria-keyshortcuts");
        el(key + (segments.length ? "-segment" : "-start")).setAttribute("aria-keyshortcuts", "Alt+" + key.toUpperCase());
        setRange(key, range);
      }
      if (!edited && segments.length >= 2) {
        setRange("a", segments.at(-2)); setRange("b", segments.at(-1));
        initialized = true;
        cancel("已选最近两个分段，可更换分段后点击“比较 A / B”。");
      }
      if (previousBoard !== boardId && ready && hasCompared && !dirty) {
        cancel("参考指数已变化，正在更新整体对比…");
        timer = setTimeout(run, 250);
      }
    },
    scopeChanged() {
      const repeat = hasCompared && !dirty;
      cancel(repeat ? "股票范围已变化，正在更新对比…" : "股票范围已变化，点击“比较 A / B”应用。");
      if (repeat && ready) timer = setTimeout(run, 250);
    }
  };
};
