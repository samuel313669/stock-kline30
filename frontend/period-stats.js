"use strict";
window.periodStatsView = (() => {
  const summaryFields = [["stocks", "完整覆盖股票"], ["scopeTotal", "范围总股票"], ["up", "上涨股票"], ["down", "下跌股票"], ["flat", "平盘股票"], ["upRate", "上涨占比"], ["avgReturn", "平均区间涨跌"], ["medianReturn", "中位区间涨跌"], ["avgAmplitude", "平均区间振幅"], ["totalVolume", "总成交量"]];
  const indexFields = [["periodReturn", "指数区间涨跌"], ["amplitude", "指数区间振幅"], ["upDays", "上涨天数"], ["downDays", "下跌天数"], ["flatDays", "平盘天数"]];
  const rankingFields = [["periodReturn", "区间涨跌"], ["amplitude", "区间振幅"], ["tradingDays", "完整交易日"], ["upDays", "上涨天数"], ["downDays", "下跌天数"], ["flatDays", "平盘天数"], ["totalVolume", "总成交量"], ["avgDailyVolume", "日均成交量"]];
  const rates = new Set(["periodReturn", "amplitude", "upRate", "avgReturn", "medianReturn", "avgAmplitude"]);
  const signed = new Set(["periodReturn", "avgReturn", "medianReturn"]);
  const number = value => value.toLocaleString("zh-CN");
  function format(key, value, delta = false) {
    if (value == null) return "—";
    const absolute = Math.abs(value), sign = value < 0 ? "−" : value > 0 && (delta || signed.has(key)) ? "+" : "";
    if (rates.has(key)) return sign + absolute.toFixed(2) + (delta ? "百分点" : "%");
    if (key.endsWith("Volume")) return sign + (absolute >= 1e8 ? (absolute / 1e8).toFixed(2) + "亿" : absolute >= 1e4 ? (absolute / 1e4).toFixed(2) + "万" : number(Math.round(absolute)));
    return sign + number(absolute);
  }
  const tone = (key, value) => signed.has(key) && value != null ? value > 0 ? "up" : value < 0 ? "down" : "" : "";
  function cards(data, fields) {
    return `<div class="period-metrics">${fields.map(([key, label]) => `<div><span>${label}</span><strong class="${tone(key, data?.[key])}">${format(key, data?.[key])}</strong></div>`).join("")}</div>`;
  }
  function compare(title, a, b, diff, fields) {
    return `<h4 class="period-heading">${title}</h4><div class="table-scroll" tabindex="0" aria-label="${title}，可横向滚动"><table class="market-table period-compare-table"><thead><tr><th scope="col">区间</th>${fields.map(([, label]) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>${[a, b, diff].map((row, i) => `<tr><th scope="row">${["A", "B", "Δ B−A"][i]}</th>${fields.map(([key]) => `<td class="${tone(key, row?.[key])}">${format(key, row?.[key], i === 2)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  return { summaryFields, indexFields, rankingFields, format, tone, cards, compare };
})();

window.createPeriodData = ({ root, request, onRetry }) => {
  let generation = 0, version = null, promise = null;
  root.innerHTML = '<div class="section-heading"><h3>整段日线统计</h3><button type="button" class="btn" data-period-retry>重试区间统计</button></div><div class="stats-padding"><progress max="1" value="0" aria-label="区间统计准备进度"></progress><p role="status" aria-live="polite"></p></div>';
  const progress = root.querySelector("progress"), status = root.querySelector("p"), retry = root.querySelector("button");
  const outdated = () => Object.assign(new Error("区间请求已更新。"), { cancelled: true });
  function prepare(marketVersion, force = false) {
    if (version === marketVersion && promise && !force) return promise;
    version = marketVersion;
    const token = ++generation;
    root.hidden = false;
    retry.disabled = true;
    progress.hidden = false; progress.value = 0; progress.max = 1;
    status.textContent = "准备日线与复权数据；现有分钟统计可继续查看。";
    promise = (async () => {
      let job = await request("/api/period-stats/jobs", { method: "POST", body: { version: marketVersion, refresh: force } });
      while (token === generation) {
        if (job.status === "failed" || job.status === "cancelled") throw new Error(job.message);
        if (job.status === "complete") {
          progress.hidden = true;
          status.textContent = "区间日线与复权数据已准备；仅完整覆盖区间的股票参与汇总和排名。" + (job.warnings?.length ? " " + job.warnings.join(" ") : "");
          return job.id;
        }
        progress.max = Math.max(1, job.total); progress.value = job.processed;
        status.textContent = `${job.phase} · ${job.processed.toLocaleString("zh-CN")} / ${job.total.toLocaleString("zh-CN")} · 分钟统计可继续查看`;
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (token !== generation) throw outdated();
        job = await request("/api/period-stats/jobs/" + encodeURIComponent(job.id));
      }
      throw outdated();
    })().catch(error => {
      if (token === generation) { status.textContent = error.message + " 可点击“重试区间统计”。"; promise = null; }
      throw error;
    }).finally(() => { if (token === generation) retry.disabled = false; });
    return promise;
  }
  retry.addEventListener("click", () => {
    if (!version) return;
    prepare(version, true).catch(() => {});
    onRetry();
  });
  return { prepare, reset() { generation++; version = promise = null; root.hidden = true; } };
};
