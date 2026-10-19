/* Daily intervals shared by fixed-baseline and optional cursor statistics. */
"use strict";
window.resolveBaselineStatisticsAnchor = (context, baselineDate) => {
  if (!baselineDate) return { at: null, error: "" };
  const full = context?.fullTimeline?.length ? context.fullTimeline : context?.timeline;
  if (!full?.length) return { at: null, error: "0轴日期不在当前已加载行情内。" };
  const index = ["week", "month", "cycle"].includes(context.period) ? full.findLastIndex(stamp => {
    const day = stamp.slice(0, 10);
    const start = context.cycles?.[stamp]?.labelStart?.slice(0, 10) || context.periodStarts?.[day]?.slice(0, 10) || day;
    return start <= baselineDate && baselineDate <= day;
  }) : context.period === "day" ? full.indexOf(baselineDate + " 15:00") : full.findLastIndex(stamp => stamp.slice(0, 10) === baselineDate);
  return index >= 0 ? { at: full[index], error: "" } : { at: null, error: "0轴日期不在当前已加载行情内。" };
};
window.createBaselineStatisticsStore = ({ request }) => {
  const horizons = [5, 10, 15, 20], sides = ["before", "after"];
  const fields = ["startClose", "endClose", "returnPct", "segmentReturnPct", "high", "low", "amplitude", "volume", "amount"];
  const preferenceKey = "kline30.comparison-baseline-anchor.v1";
  const cache = new Map(), activeEntries = new Map(), jobs = new Set(), preferenceListeners = new Set(), refreshCodes = new Set();
  let preference = "fixed";
  try { if (window.localStorage.getItem(preferenceKey) === "cursor") preference = "cursor"; } catch { }
  const keyOf = state => JSON.stringify([state.reference, state.anchorDate, state.anchorMode, state.adjust, state.syntheticBaseline]);
  const hasRow = (entry, code, requested) => requested.every(days => entry?.rows.get(code)?.windows?.[days]);
  function failure(key, message, requested) {
    return { key, error: message, windows: Object.fromEntries(requested.map(days => [days, Object.fromEntries(sides.map(side => [side,
      { ...Object.fromEntries(fields.map(field => [field, null])), reasons: Object.fromEntries(fields.map(field => [field, message])), expectedDays: days, observedDays: 0 }]))])) };
  }
  function validate(data, codes, params, entry, requested) {
    const date = value => value === null || typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
    const actual = data?.anchorDate;
    if (!actual || !date(actual) || (params.anchorMode === "exact" ? actual !== params.anchorDate
        : data.requestedAnchorDate !== params.anchorDate || actual > params.anchorDate)
        || data.adjust !== params.adjust || typeof data.calendar !== "string"
        || !Array.isArray(data.rows) || data.rows.length !== codes.length || new Set(data.rows.map(row => row.key)).size !== codes.length
        || requested.some(days => sides.some(side => {
          const span = data.ranges?.[days]?.[side], segment = data.segmentRanges?.[days]?.[side];
          const near = (data.ranges?.[days - 5] || entry.ranges?.[days - 5])?.[side];
          return !span || span.days !== days || !date(span.start) || !date(span.end)
            || span.start && span.end && span.start >= span.end
            || side === "before" && span.end !== actual || side === "after" && span.start !== actual
            || !segment || segment.days !== 5 || !date(segment.start) || !date(segment.end)
            || segment.start && segment.end && segment.start >= segment.end
            || side === "before" && (segment.start !== span.start || segment.end && segment.end > actual || (days === 5 || near) && segment.end !== (days === 5 ? actual : near.start))
            || side === "after" && (segment.end !== span.end || segment.start && segment.start < actual || (days === 5 || near) && segment.start !== (days === 5 ? actual : near.end));
        })) || data.rows.some(row => !codes.includes(row.key) || requested.some(days => sides.some(side => {
          const value = row.windows?.[days]?.[side];
          return !value || value.expectedDays !== days || !Number.isInteger(value.observedDays) || value.observedDays < 0 || value.observedDays > days
            || fields.some(field => value[field] !== null && !Number.isFinite(value[field]) || typeof value.reasons?.[field] !== "string");
        })))) throw new Error(`${params.anchorMode === "onOrBefore" ? "光标" : "0轴"}统计响应无效，请重启服务后刷新。`);
    if (requested.some(days => entry.ranges?.[days] && JSON.stringify(entry.ranges[days]) !== JSON.stringify(data.ranges[days])
        || entry.segmentRanges?.[days] && JSON.stringify(entry.segmentRanges[days]) !== JSON.stringify(data.segmentRanges[days]))
        || entry.calendar && entry.calendar !== data.calendar || entry.anchorDate && entry.anchorDate !== actual) throw new Error("共同交易日历已变化，请刷新统计。");
  }
  function publish(entry) {
    for (const subscriber of entry.subscribers) {
      const processed = subscriber.codes.filter(code => hasRow(entry, code, subscriber.horizons)).length;
      subscriber.onChange({ entry, processed, loading: processed < subscriber.codes.length });
    }
  }
  const wanted = entry => new Set([...entry.subscribers].flatMap(subscriber => subscriber.codes));
  function requirements(entry) {
    const result = new Map();
    for (const subscriber of entry.subscribers) for (const code of subscriber.codes) {
      if (!result.has(code)) result.set(code, new Set());
      for (const days of subscriber.horizons) result.get(code).add(days);
    }
    return result;
  }
  function cancelUnused(entry) {
    const requested = requirements(entry);
    for (const job of jobs) if (job.entry === entry && !job.codes.some(code => job.horizons.some(days => requested.get(code)?.has(days)))) {
      job.abort.abort(); jobs.delete(job);
    }
  }
  function trim() {
    // Readers own their active entries; retain at most four groups for reuse.
    while (cache.size > 4) cache.delete(cache.keys().next().value);
  }
  function pump() {
    for (const entry of activeEntries.values()) {
      const requested = requirements(entry);
      // Finish the current object's extra horizons before continuing a large summary.
      const extra = [...new Set([...requested.values()].flatMap(days => [...days]))].filter(days => !horizons.includes(days));
      for (const days of [...extra, null]) {
        const group = days === null ? horizons : [days];
        const pending = new Set([...jobs].filter(job => job.entry === entry && job.days === days).flatMap(job => job.codes));
        const missing = [...requested].filter(([code, needed]) => group.some(n => needed.has(n)) && !hasRow(entry, code, group) && !pending.has(code)).map(([code]) => code);
        while (jobs.size < 2 && missing.length) {
          const job = { entry, days, horizons: group, codes: missing.splice(0, 8), abort: new AbortController() };
          jobs.add(job);
          run(job);
        }
      }
    }
  }
  async function run(job) {
    const { entry, codes, abort, horizons: requested } = job;
    try {
      const data = await request("/api/stock-comparison/baseline-stats", { method: "POST", signal: abort.signal,
        body: { reference: entry.params.reference, anchorDate: entry.params.anchorDate, anchorMode: entry.params.anchorMode,
          adjust: entry.params.adjust, baselineDate: entry.params.syntheticBaseline, codes, ...(job.days === null ? {} : { days: job.days }),
          refresh: entry.refresh || codes.some(code => refreshCodes.has(code)) } });
      if (abort.signal.aborted || !jobs.has(job)) return;
      validate(data, codes, entry.params, entry, requested);
      Object.assign(entry, { anchorDate: data.anchorDate, ranges: { ...entry.ranges, ...data.ranges }, segmentRanges: { ...entry.segmentRanges, ...data.segmentRanges }, calendar: data.calendar });
      for (const row of data.rows) { merge(row); refreshCodes.delete(row.key); }
    } catch (error) {
      if (abort.signal.aborted || !jobs.has(job)) return;
      for (const code of codes) merge(failure(code, error.message, requested));
    } finally {
      if (jobs.delete(job)) { publish(entry); pump(); }
    }
    function merge(row) {
      const previous = entry.rows.get(row.key);
      entry.rows.set(row.key, { ...previous, ...row, error: job.days === null ? row.error : previous?.error,
        windows: { ...previous?.windows, ...row.windows } });
    }
  }
  return {
    keyOf,
    get preference() { return preference; },
    setPreference(value) {
      if (!["fixed", "cursor"].includes(value) || preference === value) return;
      preference = value;
      try { window.localStorage.setItem(preferenceKey, value); } catch { }
      for (const listener of preferenceListeners) listener();
    },
    onPreferenceChange(listener) { preferenceListeners.add(listener); return () => preferenceListeners.delete(listener); },
    has(params, codes, requested = horizons) { const key = keyOf(params), entry = activeEntries.get(key) || cache.get(key); return codes.every(code => hasRow(entry, code, requested)); },
    subscribe(params, codes, onChange, requested = horizons) {
      const key = keyOf(params);
      const entry = activeEntries.get(key) || cache.get(key) || { params: { ...params }, rows: new Map(), subscribers: new Set(), refresh: Boolean(params.refresh) };
      activeEntries.set(key, entry);
      cache.delete(key); cache.set(key, entry);
      const subscriber = { codes, onChange, horizons: requested };
      entry.subscribers.add(subscriber); trim(); publish(entry); pump();
      return () => { entry.subscribers.delete(subscriber); if (!entry.subscribers.size) activeEntries.delete(key); cancelUnused(entry); pump(); };
    },
    refresh() {
      for (const job of jobs) job.abort.abort();
      jobs.clear();
      for (const entry of new Set([...cache.values(), ...activeEntries.values()])) {
        for (const code of new Set([...entry.rows.keys(), ...wanted(entry)])) refreshCodes.add(code);
        entry.rows.clear(); entry.anchorDate = null; entry.ranges = null; entry.segmentRanges = null; entry.calendar = "";
        if (entry.subscribers.size) publish(entry);
      }
      cache.clear();
      pump();
    }
  };
};
window.createComparisonBaselineStats = ({ root, request, escapeHTML: esc, store = window.createBaselineStatisticsStore({ request }), topRoot = null }) => {
  const horizons = [5, 10, 15, 20], sides = ["before", "after"];
  const extraHorizons = [30, 40];
  const fields = ["startClose", "endClose", "returnPct", "segmentReturnPct", "high", "low", "amplitude", "volume", "amount"];
  const stockOnly = stock => !String(stock.key).startsWith("index-");
  const number = value => Number.isFinite(value) ? Math.abs(value) >= 1e8 ? (value / 1e8).toFixed(2) + "亿" : Math.abs(value) >= 1e4 ? (value / 1e4).toFixed(2) + "万" : value.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : "—";
  const percent = value => Number.isFinite(value) ? (value > 0 ? "+" : "") + (Math.abs(value) < .005 ? 0 : value).toFixed(2) + "%" : "—";
  const tone = value => value > 0 ? "up" : value < 0 ? "down" : "flat";
  const groupingKey = "kline30.comparison-baseline-grouping.v1";
  let grouping = "dimension", anchorPreference = store.preference;
  try { if (window.localStorage.getItem(groupingKey) === "tradingDays") grouping = "tradingDays"; } catch { }
  let sourceState = { stocks: [] }, state = sourceState, selected = null, entry = null, signature = "", unsubscribe = null, unsubscribeTop = null, timer = null;
  let loading = false, topLoading = false, processed = 0, renderStamp = "", disposed = false, syncedSelection = null;
  function targets() { return selected ? state.stocks.filter(stock => stock.key === selected) : state.stocks.filter(stockOnly); }
  const anchorLabel = () => state.cursorDriven ? "光标" : "0轴";
  function stop() { clearTimeout(timer); timer = null; unsubscribe?.(); unsubscribe = null; unsubscribeTop?.(); unsubscribeTop = null; loading = false; topLoading = false; signature = ""; }
  function returnColor(value) {
    if (!Number.isFinite(value) || Math.abs(value) < .005) return "var(--muted)";
    const from = value > 0 ? [255, 184, 190] : [152, 235, 194];
    const to = value > 0 ? [241, 90, 104] : [38, 191, 127];
    const depth = Math.min(1, Math.abs(value) / 40);
    return `rgb(${from.map((channel, i) => Math.round(channel + (to[i] - channel) * depth)).join(", ")})`;
  }
  function readings(days, side) { return targets().map(stock => entry?.rows.get(stock.key)?.windows[days]?.[side]).filter(Boolean); }
  const segmentLabel = days => `${days - 4}–${days}日`;
  function segmentEndpoints(days, side) {
    const near = days === 5 ? anchorLabel() : (side === "before" ? "前" : "后") + (days - 5) + "日";
    return side === "before" ? `前${days}日→${near}` : `${near}→后${days}日`;
  }
  function metric(days, side, field, format = number, colored = false) {
    const rows = readings(days, side), valid = rows.filter(row => Number.isFinite(row[field]));
    const total = targets().length;
    const value = selected ? valid[0]?.[field] : valid.length ? valid.reduce((sum, row) => sum + row[field], 0) / (["returnPct", "segmentReturnPct", "amplitude"].includes(field) ? valid.length : 1) : null;
    const reasons = [...new Set(rows.map(row => row.reasons?.[field]).filter(Boolean))];
    const segment = field === "segmentReturnPct", range = entry?.segmentRanges?.[days]?.[side];
    const title = [...(segment ? [`${range?.start || "—"}→${range?.end || "—"}`] : []), ...reasons].join("；");
    return `<td title="${esc(title)}"><span${colored ? ` class="${tone(value)}"` : ""}>${format(value)}</span>${segment ? `<small>${segmentEndpoints(days, side)}</small>` : ""}${!selected ? `<small>有效 ${valid.length}/${total}</small>` : ""}</td>`;
  }
  function share(days, side, sign) {
    const rows = readings(days, side).filter(row => Number.isFinite(row.returnPct));
    const count = rows.filter(row => Math.sign(row.returnPct) === sign).length;
    return `<td>${rows.length ? (count / rows.length * 100).toFixed(2) + "%" : "—"}<small>${count}/${rows.length}只</small></td>`;
  }
  function definitions() {
    const stock = state.stocks.find(stock => stock.key === selected);
    const index = stock && !stockOnly(stock), unit = index ? "点" : "元";
    const price = value => Number.isFinite(value) ? value.toFixed(2) : "—";
    const metricDefinition = (field, label, format = number, colored = false) => ({ key: field, field, label, format, colored });
    const items = [metricDefinition("returnPct", selected ? "区间涨跌幅" : "平均涨跌幅", percent, true),
      metricDefinition("segmentReturnPct", selected ? "每5日涨跌幅" : "每5日平均涨跌幅", percent, true), { key: "dates", label: "收盘区间" }];
    if (selected) items.push(metricDefinition("startClose", "起始收盘 / " + unit, price), metricDefinition("endClose", "终止收盘 / " + unit, price));
    if (selected) items.push(metricDefinition("high", "最高价 / " + unit, price), metricDefinition("low", "最低价 / " + unit, price));
    else for (const [key, label, sign] of [["upShare", "上涨占比", 1], ["downShare", "下跌占比", -1], ["flatShare", "平盘占比", 0]]) items.push({ key, label, sign, field: "returnPct" });
    items.push(metricDefinition("amplitude", selected ? "区间振幅" : "平均振幅", value => Number.isFinite(value) ? value.toFixed(2) + "%" : "—"),
      metricDefinition("volume", (selected ? "成交量" : "总成交量") + " / " + (index ? entry?.rows.get(selected)?.meta?.volumeUnit || "原始量" : "股")),
      metricDefinition("amount", (selected ? "成交额" : "总成交额") + " / 元"),
      { key: "coverage", label: selected ? "日线覆盖" : "收益样本", field: selected ? undefined : "returnPct" });
    return items;
  }
  function cell(item, days, side) {
    if (item.key === "dates") {
      const range = entry?.ranges?.[days]?.[side];
      return `<td>${esc(range?.start || "—")}<br>至 ${esc(range?.end || "—")}</td>`;
    }
    if (item.key === "coverage") {
      const values = readings(days, side), valid = values.filter(value => Number.isFinite(value.returnPct)).length;
      return `<td>${selected ? `${values[0]?.observedDays || 0}/${days}日` : `${valid}有效<br>${targets().length - valid}缺失`}</td>`;
    }
    if (item.sign !== undefined) return share(days, side, item.sign);
    return metric(days, side, item.field, item.format, item.colored);
  }
  function missing(daysList, reasonFields, includeDays) {
    const issues = [...new Set(daysList.flatMap(days => sides.flatMap(side => readings(days, side).flatMap(value => reasonFields.filter(field => value[field] === null && value.reasons?.[field])
      .map(field => (includeDays ? `${field === "segmentReturnPct" ? segmentLabel(days) : days + "个交易日"} · ` : "") + anchorLabel() + (side === "before" ? "前：" : "后：") + value.reasons[field])))))];
    return issues.length ? `<details class="baseline-stats-issues"><summary>缺失说明</summary>${issues.map(reason => `<p>${esc(reason)}</p>`).join("")}</details>` : "";
  }
  function tables() {
    const items = definitions();
    const row = (item, days, label) => `<tr data-baseline-stats-metric="${item.key}" data-baseline-stats-horizon="${days}"${item.key === "dates" ? ' class="baseline-stats-dates"' : ""}><th scope="row">${esc(label)}</th>${sides.map(side => cell(item, days, side)).join("")}</tr>`;
    const table = (label, attribute, firstColumn, rows, issues) => `<section class="baseline-stats-window" ${attribute}><h5>${esc(label)}</h5><table class="baseline-stats-table"><thead><tr><th scope="col">${firstColumn}</th><th scope="col">${anchorLabel()}前</th><th scope="col">${anchorLabel()}后</th></tr></thead><tbody>${rows}</tbody></table>${issues}</section>`;
    return grouping === "tradingDays"
      ? horizons.map(days => table(`${days}个交易日`, `data-baseline-stats-days="${days}"`, "指标", items.map(item => row(item, days, item.label)).join(""), missing([days], fields, false))).join("")
      : items.map(item => table(item.label, `data-baseline-stats-dimension="${item.key}"`, item.key === "segmentReturnPct" ? "分段" : "交易日", horizons.map(days => row(item, days, item.key === "segmentReturnPct" ? segmentLabel(days) : `${days}个交易日`)).join(""), missing(horizons, item.field ? [item.field] : [], true))).join("");
  }
  function dateNote() {
    const date = state.cursorDriven
      ? `光标 ${state.cursor.at}${state.cursor.pinned ? " · 已固定" : ""} · 实际统计日期 ${entry?.anchorDate || "—"}`
      : `0轴 ${state.baselineDate}${state.anchorDate && state.anchorDate !== state.baselineDate ? " · 实际收盘 " + state.anchorDate : ""}${anchorPreference === "cursor" ? " · 当前无光标，使用0轴" : ""}`;
    return date + " · " + (({ qfq: "前复权", hfq: "后复权", none: "不复权" })[state.adjust] || "") + (entry?.calendar ? " · 共同日历：" + entry.calendar : "");
  }
  function renderTop() {
    if (!topRoot) return;
    const stock = state.currentStock;
    topRoot.hidden = !state.baselineDate || !stock;
    if (topRoot.hidden) { topRoot.replaceChildren(); return; }
    const available = state.active && !state.stale && !state.error;
    const row = available ? entry?.rows.get(stock.key) : null;
    const actual = available ? entry?.anchorDate : null;
    const reason = state.error || (state.stale ? "行情窗口正在更新…" : !state.active ? "页面未激活" : loading ? "正在统计…" : row?.error || "统计数据未返回。");
    const baseValid = [...horizons, ...extraHorizons].some(days => sides.some(side => {
      const value = row?.windows?.[days]?.[side];
      const close = value?.[side === "before" ? "endClose" : "startClose"];
      return Number.isFinite(close) && close > 0 || Number.isFinite(value?.returnPct);
    }));
    topRoot.setAttribute("aria-label", anchorLabel() + "前后区间涨跌幅");
    topRoot.setAttribute("aria-busy", String(loading || topLoading));
    topRoot.innerHTML = `<b>${esc(stock.name)}</b><span>${esc(stock.code)}</span><span title="涨幅越大红色越深，跌幅越大绿色越深；绝对涨跌幅40%及以上为最深色。">${anchorLabel()}前后区间涨跌幅 · 实际统计日期 ${esc(actual || "—")}</span><span class="baseline-span-points">${[-40, -30, -20, -15, -10, -5, 0, 5, 10, 15, 20, 30, 40].map(offset => {
      const side = offset < 0 ? "before" : "after", days = Math.abs(offset);
      const value = row?.windows?.[days]?.[side], range = entry?.ranges?.[days]?.[side];
      const pct = offset ? value?.returnPct : baseValid ? 0 : null;
      const label = offset ? (offset < 0 ? "前" : "后") + days + "日" : "0日";
      const missing = value?.reasons?.returnPct || (offset ? extraHorizons.includes(days) && topLoading ? "正在统计…" : reason : row?.windows?.[5]?.after?.reasons?.startClose || row?.windows?.[5]?.before?.reasons?.endClose || reason);
      const title = `${offset ? range?.start || "—" : actual || "—"}→${offset ? range?.end || "—" : actual || "—"} · ${Number.isFinite(pct) ? "区间收益 " + percent(pct) : missing}`;
      return `<span class="baseline-span-point ${tone(pct)}" style="color:${returnColor(pct)}" data-baseline-offset="${offset}" title="${esc(title)}">${label} ${percent(pct)}</span>`;
    }).join("")}</span>`;
  }
  function render() {
    renderTop();
    // Moving within a date only changes this hint, preserving the tables and focus.
    const note = root.querySelector(".baseline-stats-anchor-date");
    if (note) note.textContent = dateNote();
    const stamp = JSON.stringify([signature, state.baselineDate, state.anchorDate, state.cursorDriven, anchorPreference, state.error, state.stale, state.scopeLabel, state.adjust, selected, loading, processed, entry?.anchorDate, entry?.rows.size, state.active, grouping]);
    if (stamp === renderStamp) return;
    renderStamp = stamp; root.hidden = !state.baselineDate;
    if (root.hidden) { root.replaceChildren(); return; }
    const stock = state.stocks.find(stock => stock.key === selected);
    const title = selected ? `${stock?.name || "所选对象"} ${stock?.code || ""}` : `列表汇总 · ${state.stocks.filter(stockOnly).length}只股票`;
    const failed = targets().filter(stock => entry?.rows.get(stock.key)?.error).length;
    const failureReasons = [...new Set(targets().map(stock => entry?.rows.get(stock.key)?.error).filter(Boolean))];
    const failureNote = `${failed}项加载失败，汇总仅含各指标有效样本，可刷新重试。${failureReasons.length === 1 ? failureReasons[0] : ""}`;
    const focusedGrouping = root.contains(root.ownerDocument.activeElement) ? root.ownerDocument.activeElement?.dataset.baselineStatsGrouping : null;
    const focusedMode = root.contains(root.ownerDocument.activeElement) ? root.ownerDocument.activeElement?.dataset.baselineStatsAnchor : null;
    const label = anchorLabel();
    root.setAttribute("aria-busy", String(loading || Boolean(state.stale)));
    root.innerHTML = `<div class="baseline-stats-heading"><h4>${label}前后统计</h4>${selected ? '<button class="text-button" type="button" data-baseline-stats-summary>返回列表汇总</button>' : ""}</div>
      <div class="baseline-stats-modes" role="group" aria-label="统计基准"><span>统计基准：</span>${[["fixed", "固定0轴"], ["cursor", "跟随光标"]].map(([value, text]) => `<button class="btn" type="button" data-baseline-stats-anchor="${value}" aria-pressed="${anchorPreference === value}">${text}</button>`).join("")}</div>
      <div class="baseline-stats-grouping" role="group" aria-label="前后统计分组方式">${[["tradingDays", "按交易日"], ["dimension", "按对比维度"]].map(([value, text]) => `<button class="btn" type="button" data-baseline-stats-grouping="${value}" aria-pressed="${grouping === value}">${text}</button>`).join("")}</div>
      <b class="baseline-stats-target">${esc(title)}</b><p class="section-note baseline-stats-anchor-date">${esc(dateNote())}</p><p class="section-note baseline-stats-status" role="status">${esc(state.stale ? "行情窗口正在更新…" : state.error || (loading ? `正在统计 ${processed}/${targets().length}项…` : failed ? failureNote : !targets().length ? "当前列表没有可统计股票，点选指数可查看其统计。" : selected ? `区间涨幅：前N日→${label}；${label}→后N日。` : "全部分页股票等权汇总，各指标独立剔除缺失样本。"))}</p>${!state.stale && !state.error && targets().length && !loading ? tables() : ""}<p class="section-note baseline-stats-method">按共同交易日计数；前侧含${label}统计当日，后侧从下一交易日开始。每5日涨跌幅按距离${label}由近到远分段，仅要求两端收盘及必要因子有效，悬停数值查看实际日期。振幅＝（区间最高−最低）÷起始收盘；缺失不补值，未来不足不缩短区间。${state.cursorDriven ? "光标日期尚未收盘时，使用不晚于该日期的最近已收盘共同交易日。" : ""}${!selected ? "每5日收益按该段有效股票等权平均，量额为有效样本合计。" : ""}</p>`;
    if (focusedGrouping) root.querySelector(`[data-baseline-stats-grouping="${focusedGrouping}"]`)?.focus({ preventScroll: true });
    if (focusedMode) root.querySelector(`[data-baseline-stats-anchor="${focusedMode}"]`)?.focus({ preventScroll: true });
  }
  function load(key, codes) {
    clearTimeout(timer); timer = null;
    signature = JSON.stringify([key, codes, topRoot ? state.currentStock?.key : null]);
    const previousSubscription = unsubscribe, previousTopSubscription = unsubscribeTop;
    unsubscribeTop = null; topLoading = Boolean(topRoot && state.currentStock);
    unsubscribe = store.subscribe(state, codes, snapshot => {
      if (disposed) return;
      entry = snapshot.entry; processed = snapshot.processed; loading = snapshot.loading; render();
    });
    if (topRoot && state.currentStock) unsubscribeTop = store.subscribe(state, [state.currentStock.key], snapshot => {
      if (disposed) return;
      entry = snapshot.entry; topLoading = snapshot.loading; renderTop();
    }, extraHorizons);
    previousSubscription?.();
    previousTopSubscription?.();
  }
  function sync(next, immediate = false) {
    if (disposed) return;
    const previous = state;
    sourceState = next;
    const cursorDriven = anchorPreference === "cursor" && Boolean(next.cursor?.at);
    state = { ...next, cursorDriven, anchorMode: cursorDriven ? "onOrBefore" : "exact",
      anchorDate: cursorDriven ? next.cursor.at.slice(0, 10) : next.anchorDate, error: cursorDriven ? "" : next.error };
    if (selected && !state.stocks.some(stock => stock.key === selected)) selected = null;
    if (signature && syncedSelection === selected && ["stocks", "active", "stale", "baselineDate", "anchorDate", "anchorMode", "error", "reference", "adjust", "syntheticBaseline", "scopeLabel", "currentStock"].every(field => previous[field] === state[field])) { render(); return; }
    syncedSelection = selected;
    if (!state.active || !state.baselineDate || !state.anchorDate || state.error) { stop(); entry = null; render(); return; }
    const key = store.keyOf(state);
    const codes = [...new Set([...targets().map(stock => stock.key), ...(state.currentStock ? [state.currentStock.key] : [])])].sort();
    const nextSignature = JSON.stringify([key, codes, topRoot ? state.currentStock?.key : null]);
    if (state.stale && signature !== nextSignature) { stop(); entry = null; render(); return; }
    // A viewport transition with the same daily inputs can keep its running work.
    if (state.stale) state = { ...state, stale: false };
    if (signature !== nextSignature) {
      const dateChanged = previous.anchorDate !== state.anchorDate || previous.anchorMode !== state.anchorMode;
      if (!immediate && state.cursorDriven && dateChanged && (!store.has(state, codes) || topRoot && state.currentStock && !store.has(state, [state.currentStock.key], extraHorizons))) {
        stop(); entry = null; signature = nextSignature; processed = 0; loading = true; render();
        timer = setTimeout(() => { timer = null; load(key, codes); }, 150);
      } else load(key, codes);
    }
    else render();
  }
  root.addEventListener("click", event => {
    const mode = event.target.closest("[data-baseline-stats-anchor]");
    if (mode && mode.dataset.baselineStatsAnchor !== anchorPreference) {
      store.setPreference(mode.dataset.baselineStatsAnchor);
    }
    const button = event.target.closest("[data-baseline-stats-grouping]");
    if (button && button.dataset.baselineStatsGrouping !== grouping) {
      grouping = button.dataset.baselineStatsGrouping;
      try { window.localStorage.setItem(groupingKey, grouping); } catch { }
      render();
    }
    if (event.target.closest("[data-baseline-stats-summary]")) { selected = null; sync(sourceState, true); }
  });
  const removePreferenceListener = store.onPreferenceChange(() => {
    anchorPreference = store.preference; sync(sourceState, true);
  });
  return {
    sync,
    select(key) { selected = key; if (sourceState.stocks.length) sync(sourceState, true); },
    refresh() { stop(); store.refresh(); entry = null; renderStamp = ""; render(); },
    stop() { stop(); entry = null; sourceState = { ...sourceState, active: false }; state = { ...state, active: false }; render(); },
    dispose() { disposed = true; stop(); removePreferenceListener(); root.replaceChildren(); topRoot?.replaceChildren(); }
  };
};
