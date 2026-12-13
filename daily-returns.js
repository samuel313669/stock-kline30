/* Daily returns are independent of the intraday candle visibility controls. */
"use strict";
(() => {
  const storageKey = "kline30.daily-return-thresholds.v1";
  const settings = { up: 3, down: 3 };
  const listeners = new Set();
  let storageAvailable = true;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const key of ["up", "down"]) if (typeof saved?.[key] === "number" && Number.isFinite(saved[key]) && saved[key] >= 0) settings[key] = saved[key];
  } catch (error) { storageAvailable = error instanceof SyntaxError; }
  function decimalRatio(value) {
    const [base, power = "0"] = String(value).toLowerCase().split("e");
    const decimals = (base.split(".")[1] || "").length;
    const exponent = Number(power) - decimals;
    let n = BigInt(base.replace(".", "")), d = 1n;
    if (exponent < 0) d = 10n ** BigInt(-exponent);
    else n *= 10n ** BigInt(exponent);
    return [n, d];
  }
  function compare(row, threshold, absolute = false) {
    let [n, d] = row.returnRatio ? row.returnRatio.map(BigInt) : decimalRatio(row.returnPct);
    if (absolute && n < 0n) n = -n;
    const [tn, td] = decimalRatio(threshold);
    const delta = n * td - tn * d;
    return delta > 0n ? 1 : delta < 0n ? -1 : 0;
  }
  function summarize(rows, thresholds) {
    const valid = rows.filter(r => Number.isFinite(r.returnPct));
    const bins = { up: [0, 0, 0, 0], down: [0, 0, 0, 0], flat: 0 };
    const hits = { up: [], down: [] };
    let up = 0, down = 0, sum = 0, highest = null, lowest = null;
    for (const row of valid) {
      const sign = compare(row, 0);
      sum += row.returnPct;
      if (sign === 0) { bins.flat++; continue; }
      const direction = sign > 0 ? "up" : "down";
      if (sign > 0) {
        up++;
        if (!highest || row.returnPct > highest.returnPct) highest = row;
      } else {
        down++;
        if (!lowest || row.returnPct < lowest.returnPct) lowest = row;
      }
      const index = compare(row, 1, true) < 0 ? 0 : compare(row, 3, true) < 0 ? 1 : compare(row, 5, true) < 0 ? 2 : 3;
      bins[direction][index]++;
      if (compare(row, thresholds[direction], true) > 0) hits[direction].push(row);
    }
    return { count: valid.length, up, down, flat: bins.flat, bins, hits, highest, lowest,
      average: valid.length ? sum / valid.length : null, upRate: valid.length ? up / valid.length * 100 : null };
  }
  function splitMarkerIntervals(dates, markerDates) {
    if (!dates.length) return [];
    const triggers = [...new Set(markerDates)].filter(day => dates[0] <= day && day <= dates.at(-1)).sort();
    if (!triggers.length) return [];
    const result = [];
    let begin = 0;
    function append(end, triggerDate) {
      if (end <= begin) return;
      const days = dates.slice(begin, end);
      result.push({ id: days[0] + ":" + days.at(-1), start: days[0], end: days.at(-1), dates: days, triggerDate });
      begin = end;
    }
    for (const trigger of triggers) {
      let end = begin;
      while (end < dates.length && dates[end] <= trigger) end++;
      append(end, trigger);
    }
    append(dates.length, null);
    return result;
  }
  function distribution(stats) {
    return [...[3, 2, 1, 0].map(i => ({ id: "down:" + i, label: ["跌 0–1%", "跌 1–3%", "跌 3–5%", "跌 ≥5%"][i], count: stats.bins.down[i], direction: "down" })),
      { id: "flat", label: "平盘 0%", count: stats.flat, direction: "flat" },
      ...[0, 1, 2, 3].map(i => ({ id: "up:" + i, label: ["涨 0–1%", "涨 1–3%", "涨 3–5%", "涨 ≥5%"][i], count: stats.bins.up[i], direction: "up" }))];
  }
  window.dailyReturnStats = { summarize, splitMarkerIntervals, getSettings: () => ({ ...settings }), setSettings(value) {
    for (const key of ["up", "down"]) if (typeof value?.[key] !== "number" || !Number.isFinite(value[key]) || value[key] < 0) throw new Error("每日涨跌阈值无效。");
    Object.assign(settings, value);
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); storageAvailable = true; } catch { storageAvailable = false; }
    for (const listener of listeners) listener();
  } };
  window.createDailyReturns = ({ root, request, key, year, adjustment, endpoint = `/api/stocks/${encodeURIComponent(key)}/daily-returns`, historyDays = null, allHistory = false, baselineDate = null, refresh = false, esc }) => {
    let data = null, dates = [], disposed = false, generation = 0, controller = null, paused = false;
    let segments = [], segmentSignature = "", comparisonA = "", comparisonB = "";
    const pct = v => v === null ? "—" : (v > 0 ? "+" : "") + v.toFixed(2) + "%";
    const tone = v => v > 0 ? "up" : v < 0 ? "down" : "";
    root.innerHTML = `<div class="section-heading"><div><h3>每日涨跌统计</h3><p class="section-note daily-range"></p></div><button class="btn daily-retry" type="button">刷新每日统计</button></div>
      <p class="daily-status stats-padding" role="status"></p><div class="daily-content" hidden>
      <div class="daily-metrics metrics-grid" aria-live="polite"></div>
      <div class="daily-columns"><section><h4>每日涨跌分布</h4><p class="section-note">柱长按最多天数的档位缩放；右侧为天数 / 有效日占比</p>
      <div class="daily-bin-chart" role="list" aria-label="每日涨跌幅分布图"></div>
      <details class="daily-bin-details"><summary>查看分布数据表</summary><div class="table-scroll"><table aria-label="每日涨跌幅分布"><thead><tr><th>绝对涨跌幅</th><th>上涨天数 / 占比</th><th>下跌天数 / 占比</th></tr></thead><tbody class="daily-bins"></tbody></table></div></details></section>
      <section><h4>超过指定阈值</h4><div class="daily-thresholds">${["up", "down"].map(k => `<label>${k === "up" ? "上涨" : "下跌"}超过 <input class="daily-threshold-${k}" aria-label="每日${k === "up" ? "涨幅" : "跌幅"}阈值百分比" type="number" min="0" step="any" required value="${settings[k]}"> %</label>`).join("")}</div>
      <p class="daily-setting-note section-note" role="status"></p><p class="daily-hit-summary"></p>
      <details class="daily-details"><summary>查看命中日期明细</summary><div class="table-scroll daily-hit-scroll"><table aria-label="超过涨跌阈值的日期"><thead><tr><th>日期</th><th>方向</th><th>日涨跌幅</th><th>前收日期</th></tr></thead><tbody class="daily-hits"></tbody></table></div></details></section></div>
      <details class="daily-marker-comparison" aria-label="竖线区间每日涨跌分布对比" hidden><summary>按竖线区间对比每日涨跌分布</summary><div class="daily-comparison-controls"><label>区间 A<select class="daily-comparison-a" aria-label="每日分布对比区间A"></select></label><label>区间 B<select class="daily-comparison-b" aria-label="每日分布对比区间B"></select></label><button class="btn daily-comparison-swap" type="button">交换 A / B</button></div>
      <p class="daily-comparison-note section-note" role="status"></p><div class="daily-comparison-results"><div class="table-scroll"><table aria-label="竖线区间每日统计对比"><thead><tr><th>指标</th><th>区间 A</th><th>区间 B</th><th>差异 B − A</th></tr></thead><tbody class="daily-comparison-metrics"></tbody></table></div><p class="section-note daily-comparison-legend"><span>A</span><span>B</span> 柱长按各区间有效日占比绘制；差异单位为百分点</p><div class="daily-comparison-distribution" role="list" aria-label="竖线区间涨跌分布对比图"></div></div></details>
      <details class="daily-coverage"><summary>查看数据覆盖情况</summary><ul></ul></details></div>
      <details class="stat-method"><summary>每日统计口径</summary><p>仅统计当前图表日期范围内已收盘的个股日线，不受30分钟时段显隐影响。日涨跌幅 =（当日收盘 / 前一条有效个股日线收盘 − 1）×100%，前后价格跟随当前复权方式；年初使用上一年最近的有效收盘作基准，停牌日期不补零。</p><p>各日等权，平均值不是累计收益。平盘独列；分档为(0,1%)、[1%,3%)、[3%,5%)、≥5%，阈值严格超过才计入，按未四舍五入的收益判断。前复权与后复权的日收益相同。不复权时除权除息可能影响日收益。</p></details>`;
    const el = name => root.querySelector(".daily-" + name);
    function render() {
      if (disposed) return;
      el("range").textContent = dates.length ? `${dates[0]} — ${dates.at(-1)} · 跟随图表日期窗口` : "等待图表日期范围";
      for (const k of ["up", "down"]) if (document.activeElement !== el("threshold-" + k)) el("threshold-" + k).value = settings[k];
      if (!data || !dates.length) return;
      const rows = data.rows.filter(r => dates[0] <= r.date && r.date <= dates.at(-1));
      const stats = summarize(rows, settings), denominator = stats.count;
      const ratio = count => denominator ? (count / denominator * 100).toFixed(2) + "%" : "—";
      const metric = (title, value, note, cls = "") => `<div class="metric"><span class="metric-label">${title}</span><strong class="metric-value ${cls}">${value}</strong><span class="metric-detail">${note}</span></div>`;
      el("content").hidden = false;
      el("status").textContent = `${data.meta.source} · ${data.meta.adjustment} · 日线截至 ${data.meta.dataEnd || "暂无"} · 有效 ${stats.count} 日${stats.count ? "" : " · 当前范围无有效日收益样本"}${data.meta.factorWarning ? " · " + data.meta.factorWarning : ""}`;
      el("metrics").innerHTML = metric("有效天数", stats.count, `涨 ${stats.up} · 跌 ${stats.down} · 平 ${stats.flat}`) +
        metric("上涨占比", stats.upRate === null ? "—" : stats.upRate.toFixed(2) + "%", "平盘计入分母") +
        metric("日均涨跌幅", pct(stats.average), "每日涨跌幅算术平均", tone(stats.average)) +
        metric("最大涨幅", pct(stats.highest?.returnPct ?? null), stats.highest?.date || "无上涨日", "up") +
        metric("最大跌幅", pct(stats.lowest?.returnPct ?? null), stats.lowest?.date || "无下跌日", "down");
      el("bins").innerHTML = ["(0, 1%)", "[1%, 3%)", "[3%, 5%)", "≥ 5%"].map((label, i) => `<tr><th>${label}</th>${["up", "down"].map(k => `<td class="${k}">${stats.bins[k][i]} / ${ratio(stats.bins[k][i])}</td>`).join("")}</tr>`).join("") + `<tr><th>平盘（0%）</th><td colspan="2">${stats.flat} / ${ratio(stats.flat)}</td></tr>`;
      const chartBins = distribution(stats);
      const maxBin = Math.max(1, ...chartBins.map(bin => bin.count));
      el("bin-chart").innerHTML = chartBins.map(bin => `<div class="daily-bin-row" role="listitem"><span class="daily-bin-label ${bin.direction}">${bin.label}</span><span class="daily-bin-track" aria-hidden="true"><span class="daily-bin-bar ${bin.direction}" style="width:${bin.count / maxBin * 100}%"></span></span><span class="daily-bin-value">${bin.count} / ${ratio(bin.count)}</span></div>`).join("");
      el("hit-summary").textContent = `上涨 > ${settings.up}%：${stats.hits.up.length} 日（${ratio(stats.hits.up.length)}） · 下跌 > ${settings.down}%：${stats.hits.down.length} 日（${ratio(stats.hits.down.length)}）`;
      const hits = [...stats.hits.up, ...stats.hits.down].sort((a, b) => b.date.localeCompare(a.date));
      el("hits").innerHTML = hits.map(r => `<tr><th>${esc(r.date)}</th><td class="${tone(r.returnPct)}">${r.returnPct > 0 ? "上涨" : "下跌"}</td><td class="${tone(r.returnPct)}" title="${esc(r.returnPct)}%">${pct(r.returnPct)}</td><td>${esc(r.baselineDate)}</td></tr>`).join("") || '<tr><td colspan="4">没有超过阈值的日期。</td></tr>';
      const present = new Set(rows.map(r => r.date));
      const issues = [...rows.filter(r => r.returnPct === null).map(r => `${r.date}：${r.reason}`),
        ...dates.filter(d => !present.has(d)).map(d => `${d}：${d > data.meta.cutoff ? "尚未收盘，不参与每日统计" : "图表有分钟行情，但缺少日线"}`)];
      el("coverage").hidden = !issues.length;
      el("coverage").querySelector("ul").innerHTML = issues.map(t => `<li>${esc(t)}</li>`).join("");
      renderComparison();
    }
    function renderComparison() {
      el("marker-comparison").hidden = !segments.length;
      if (!segments.length || !data) return;
      const a = segments.find(segment => segment.id === comparisonA), b = segments.find(segment => segment.id === comparisonB);
      const valid = a && b && a.id !== b.id;
      el("comparison-results").hidden = !valid;
      el("comparison-swap").disabled = !valid;
      if (!valid) { el("comparison-note").textContent = segments.length < 2 ? "当前只有一个区间，可降低竖线阈值或选择其他指数后对比。" : "请选择两个不同的竖线区间。"; return; }
      const rangeStats = segment => {
        const rows = data.rows.filter(row => segment.start <= row.date && row.date <= segment.end);
        const stats = summarize(rows, settings), present = new Set(rows.map(row => row.date));
        return { ...stats, excluded: rows.filter(row => !Number.isFinite(row.returnPct)).length + segment.dates.filter(day => !present.has(day)).length };
      };
      const sa = rangeStats(a), sb = rangeStats(b);
      const number = value => value === null ? "—" : value.toFixed(2);
      const rate = (count, total) => total ? count / total * 100 : null;
      const delta = (left, right, suffix = "") => left === null || right === null ? "—" : (right - left > 0 ? "+" : "") + number(right - left) + suffix;
      el("comparison-note").textContent = `A：${a.start}—${a.end} · B：${b.start}—${b.end} · 按${historyDays || allHistory ? "全部已载入日期的" : "全年"}竖线区间统计，包含结束日，不随图表缩放裁剪；排除无有效日收益 A ${sa.excluded} 日 / B ${sb.excluded} 日。`;
      const countRow = (label, field) => `<tr data-comparison-metric="${field}"><th>${label}</th><td>${sa[field]}</td><td>${sb[field]}</td><td>${sb[field] > sa[field] ? "+" : ""}${sb[field] - sa[field]}</td></tr>`;
      el("comparison-metrics").innerHTML = countRow("有效天数", "count") + countRow("上涨天数", "up") + countRow("下跌天数", "down") + countRow("平盘天数", "flat")
        + `<tr data-comparison-metric="upRate"><th>上涨占比</th><td>${sa.upRate === null ? "—" : number(sa.upRate) + "%"}</td><td>${sb.upRate === null ? "—" : number(sb.upRate) + "%"}</td><td>${delta(sa.upRate, sb.upRate, " 个百分点")}</td></tr>`
        + `<tr data-comparison-metric="average"><th>日均涨跌幅</th><td class="${tone(sa.average)}">${pct(sa.average)}</td><td class="${tone(sb.average)}">${pct(sb.average)}</td><td>${delta(sa.average, sb.average, " 个百分点")}</td></tr>`;
      const ba = distribution(sa), bb = distribution(sb);
      el("comparison-distribution").innerHTML = ba.map((bin, i) => {
        const pa = rate(bin.count, sa.count), pb = rate(bb[i].count, sb.count);
        const bar = (label, count, value) => `<div><b>${label.toUpperCase()}</b><span class="daily-bin-track" aria-hidden="true"><span class="daily-comparison-bar-${label}" style="width:${value ?? 0}%"></span></span><span>${count} / ${value === null ? "—" : number(value) + "%"}</span></div>`;
        return `<div class="daily-comparison-bin" data-comparison-bin="${bin.id}" role="listitem"><span class="${bin.direction}">${bin.label}</span><div class="daily-comparison-tracks">${bar("a", bin.count, pa)}${bar("b", bb[i].count, pb)}</div><span class="daily-comparison-delta">${delta(pa, pb, " 个百分点")}</span></div>`;
      }).join("");
    }
    function setSegments(next) {
      const signature = next.map(segment => segment.id + ":" + segment.triggerDate).join("|");
      if (signature === segmentSignature) return;
      segmentSignature = signature; segments = next;
      if (segments.length && !segments.some(segment => segment.id === comparisonA)) comparisonA = segments.at(-2)?.id || segments[0]?.id || "";
      if (segments.length && !segments.some(segment => segment.id === comparisonB)) comparisonB = segments.at(-1)?.id || "";
      const options = segments.map((segment, i) => `<option value="${esc(segment.id)}">第${i + 1}段 · ${segment.start}—${segment.end}${segment.triggerDate ? " · 触发 " + segment.triggerDate : " · 尾段"}</option>`).join("");
      for (const label of ["a", "b"]) el("comparison-" + label).innerHTML = options;
      el("comparison-a").value = comparisonA; el("comparison-b").value = comparisonB;
      renderComparison();
    }
    for (const label of ["a", "b"]) el("comparison-" + label).addEventListener("change", () => {
      comparisonA = el("comparison-a").value; comparisonB = el("comparison-b").value; renderComparison();
    });
    el("comparison-swap").addEventListener("click", () => {
      [comparisonA, comparisonB] = [comparisonB, comparisonA];
      el("comparison-a").value = comparisonA; el("comparison-b").value = comparisonB; renderComparison();
    });
    function settingNote() {
      const invalid = ["up", "down"].some(k => !el("threshold-" + k).checkValidity());
      el("setting-note").textContent = invalid ? "请填写非负有限阈值，统计暂沿用上次有效值。" : storageAvailable ? "所有股票共用阈值，自动保存在当前浏览器。" : "浏览器无法保存，阈值仅在本次打开页面内保留。";
    }
    for (const k of ["up", "down"]) el("threshold-" + k).addEventListener("input", () => {
      const input = el("threshold-" + k), value = input.valueAsNumber;
      if (input.checkValidity() && Number.isFinite(value) && value >= 0) {
        settings[k] = value;
        try { localStorage.setItem(storageKey, JSON.stringify(settings)); storageAvailable = true; } catch { storageAvailable = false; }
        for (const listener of listeners) listener();
      }
      settingNote();
    });
    async function load(force) {
      const version = ++generation;
      controller?.abort(); controller = new AbortController();
      const signal = controller.signal;
      data = null;
      el("content").hidden = true;
      el("retry").disabled = true;
      el("status").textContent = key.startsWith("index-") ? "正在读取行业指数日线…" : "正在读取个股日线与复权因子…";
      try {
        const result = await request(`${endpoint}?year=${year}&adjust=${adjustment}${allHistory ? "&allHistory=1" : historyDays ? "&historyDays=" + historyDays : ""}${baselineDate ? "&baselineDate=" + encodeURIComponent(baselineDate) : ""}${force ? "&refresh=1" : ""}`, { signal });
        if (disposed || version !== generation) return;
        if (!Array.isArray(result.rows) || result.key !== key) throw new Error("每日行情格式无效，请重试。");
        data = result;
        render();
      } catch (error) {
        if (!disposed && version === generation && !error.cancelled) el("status").textContent = error.message + " 可点击刷新每日统计重试。";
      } finally { if (!disposed && version === generation) el("retry").disabled = false; }
    }
    const sync = () => { render(); settingNote(); };
    listeners.add(sync);
    el("retry").addEventListener("click", () => load(true));
    settingNote();
    load(refresh);
    return { pause() { paused = true; generation++; controller?.abort(); }, resume() { if (paused) { paused = false; if (!data && !disposed) load(false); } }, setWindow(nextDates) { dates = nextDates; sync(); }, setSegments,
      getComparison: () => ({ a: comparisonA, b: comparisonB, expanded: el("marker-comparison").open }), restoreComparison(value) {
        if (!value) return;
        el("marker-comparison").open = value.expanded === true;
        if (!segments.length || segments.some(segment => segment.id === value.a)) comparisonA = value.a;
        if (!segments.length || segments.some(segment => segment.id === value.b)) comparisonB = value.b;
        el("comparison-a").value = comparisonA; el("comparison-b").value = comparisonB; renderComparison();
      }, dispose() { disposed = true; generation++; controller?.abort(); listeners.delete(sync); } };
  };
})();
