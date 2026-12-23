"use strict";
window.KlineDataStatus = (() => {
  const records = new Map();
  const context = { view: "chart", stock: null, board: null, notice: "" };
  let root;
  const esc = value => String(value ?? "—").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  function render() {
    root ||= document.getElementById("data-status");
    if (!root) return;
    const chartView = context.view === "chart" || context.view === "trading";
    const minute = records.get(chartView ? "minute:" + context.stock : "market");
    const daily = records.get(chartView ? "daily:" + context.stock : "period");
    const board = records.get("board:" + context.board);
    const chips = records.get("chips:" + context.stock);
    const factor = chartView ? daily?.factorFetchedAt ? daily : minute : daily;
    const factorWarning = [...new Set([factor?.factorWarning, chartView ? minute?.factorWarning : null].filter(Boolean))].join(" ");
    const index = context.stock?.startsWith("index-");
    const groups = [[index ? "指数行情" : "分钟行情", minute], [index ? "指数日线" : "个股日线", daily], ["参考指数", board]];
    if (chartView && context.chipsEnabled) groups.push([chips?.estimated ? "筹码成本（本地估算）" : "筹码成本", chips]);
    root.querySelector("summary").textContent = "数据状态 · 行情截至 " + (minute?.dataEnd || "等待加载") + (minute?.status === "running" ? " · 刷新中" : "") + (context.notice ? " · " + context.notice : "");
    const healthText = document.getElementById("workbench-health-text");
    if (healthText) healthText.textContent = minute?.status === "running" ? "刷新中" : minute?.dataEnd ? `截至 ${minute.dataEnd}` : "本地行情";
    root.querySelector(".data-status-grid").innerHTML = groups.map(([label, item]) => `<div><strong>${label}</strong><span>截至 ${esc(item?.dataEnd)}</span><small>${esc(item?.status === "running" ? "刷新中" : item?.error || item?.notice || (item ? "已加载" : "等待加载"))}</small>${item?.incompleteBars > 0 ? `<small>已略过 ${esc(item.incompleteBars)} 个不完整30分钟区间</small>` : ""}<small>文件/缓存更新 ${esc(item?.localUpdatedAt || item?.updatedAt)}</small></div>`).join("") + `<div><strong>复权因子</strong><span>${esc(factor?.factorFetchedAt || "尚未获取 / 当前口径无需复权")}</span><small>${esc(factorWarning || factor?.warnings?.join(" ") || (factor?.factorCache ? "使用有效缓存" : factor?.factorFetchedAt ? "已同步" : ""))}</small></div>`;
  }
  function observe(path, data) {
    if (!data || typeof data !== "object") return;
    const stock = path.match(/^\/api\/(?:stocks|industry-indices|board-indices)\/([0-9]{6}|index-(?:sh|sz|bj)-[0-9]{6}|index-industry-(?:equal|median)-[XT][0-9]+|index-custom-equal-bank-(?:resonance|opposite|remainder))(\/(daily-returns|chip-costs))?(?:\?|$)/);
    if (stock) records.set((stock[3] === "chip-costs" ? "chips:" : stock[3] === "daily-returns" ? "daily:" : "minute:") + stock[1], { ...data.meta, updatedAt: data.meta?.fetchedAt || data.meta?.updatedAt, notice: data.meta?.warning || data.meta?.notice, status: "complete" });
    else if (path === "/api/market-stats/query") records.set("market", { ...data.dataMeta, dataEnd: data.calendarEnd, status: "complete" });
    else if (path === "/api/market-stats/jobs" || path.startsWith("/api/market-stats/jobs/")) records.set("market", { ...records.get("market"), dataEnd: data.dataEnd || records.get("market")?.dataEnd, status: data.status, error: data.message });
    else if (path === "/api/period-stats/query") records.set("period", { ...data.dataMeta, status: "complete", warnings: data.warnings });
    else if (path.startsWith("/api/period-stats/jobs")) records.set("period", { ...records.get("period"), status: data.status, error: data.message, warnings: data.warnings });
    else if (path === "/api/market-stats/segments" && data.board) records.set("board:" + data.board.id, { dataEnd: data.boardDataEnd, status: "complete", ...data.dataMeta });
    render();
  }
  return { observe, setContext(value) { if (!("notice" in value) && (("stock" in value) || ("view" in value && value.view !== context.view))) context.notice = ""; Object.assign(context, value); render(); }, fail(path, error) {
    if (error.cancelled) return;
    const stock = path.match(/^\/api\/(?:stocks|industry-indices|board-indices)\/([0-9]{6}|index-(?:sh|sz|bj)-[0-9]{6}|index-industry-(?:equal|median)-[XT][0-9]+|index-custom-equal-bank-(?:resonance|opposite|remainder))(\/(daily-returns|chip-costs))?(?:\?|$)/);
    const key = stock ? (stock[3] === "chip-costs" ? "chips:" : stock[3] === "daily-returns" ? "daily:" : "minute:") + stock[1] : path === "/api/market-stats/query" ? "market" : path === "/api/period-stats/query" ? "period" : null;
    if (key) records.set(key, { ...records.get(key), status: "error", error: error.message });
    render();
  } };
})();
