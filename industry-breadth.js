/* A single subscription supplies both industry panes for the active stock view. */
"use strict";
window.KlineIndustryBreadth = (() => {
  let lifecycleQueue = Promise.resolve();
  const enqueue = operation => {
    const pending = lifecycleQueue.then(operation);
    lifecycleQueue = pending.catch(() => {});
    return pending;
  };
  return {
    pointKey(date, time, period) {
      if (period === "month") return date.slice(0, 7);
      if (period === "week") {
        const day = new Date(date + "T00:00:00Z");
        day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
        return day.toISOString().slice(0, 10);
      }
      return date + " " + time;
    },
    create({ request, onChange }) {
      let signature = "", generation = 0, controller = null, job = null, timer = null;
      let state = { result: null, message: "等待行业统计" };
      const cancel = id => request(`/api/indicator-stats/jobs/${encodeURIComponent(id)}/cancel`,
        { method: "POST", body: {} }).catch(() => {});
      function publish(next) { state = next; onChange(); }
      function stop() {
        generation++; controller?.abort(); clearTimeout(timer);
        if (job && ["queued", "running"].includes(job.status)) {
          const id = job.id;
          enqueue(() => cancel(id));
        }
        job = null; signature = "";
      }
      async function observe(next, version) {
        if (version !== generation) return;
        job = next;
        if (["failed", "cancelled"].includes(job.status)) throw new Error(job.error || "行业统计已取消");
        if (job.status !== "complete") {
          publish({ result: null, message: `${job.phase || "正在统计行业"} · ${job.processed || 0} / ${job.total || 0}只` });
          timer = setTimeout(async () => {
            try { await observe(await request(`/api/indicator-stats/jobs/${encodeURIComponent(job.id)}`, { signal: controller.signal }), version); }
            catch (error) { fail(error, version); }
          }, 500);
          return;
        }
        const result = await request("/api/indicator-stats/query", { method: "POST", signal: controller.signal,
          body: { consumer: "industry-breadth", version: job.version || job.id } });
        if (version !== generation) return;
        if (!Array.isArray(result.series) || !result.industry || !Number.isFinite(result.memberTotal)) throw new Error("行业统计结果无效。");
        for (const point of result.series) for (const [kind, directions] of [["change", ["up", "down"]], ["amplitude", ["amplitude"]]]) {
          const stats = point[kind];
          if (typeof point.point !== "string" || !Number.isInteger(stats?.eligible) || stats.eligible < 0 || stats.eligible > result.memberTotal
            || directions.some(direction => !Array.isArray(stats.counts?.[direction]) || stats.counts[direction].length !== 5
              || !Array.isArray(stats.rates?.[direction]) || stats.rates[direction].length !== 5
              || stats.counts[direction].some(count => !Number.isInteger(count) || count < 0 || count > stats.eligible)
              || stats.rates[direction].some(rate => rate !== null && (!Number.isFinite(rate) || rate < 0 || rate > 100)))) throw new Error("行业统计结果无效。");
        }
        result.points = new Map(result.series.map(point => [point.point, point]));
        publish({ result, message: `${result.industry.name} · 当前成员 ${result.memberTotal}只 · 历史使用当前成员` });
      }
      function fail(error, version) {
        if (version === generation && !error.cancelled && error.name !== "AbortError") publish({ result: null, message: error.message || String(error) });
      }
      return { snapshot: () => state, stop,
        sync(context, message = "", refresh = false) {
          const key = context ? JSON.stringify(context) : message;
          if (!refresh && key === signature) return;
          stop(); signature = key;
          if (!context) { publish({ result: null, message: message || "等待行业统计" }); return; }
          const version = generation;
          controller = new AbortController();
          publish({ result: null, message: "正在读取行业成员行情…" });
          enqueue(async () => {
            if (version !== generation) return;
            // Finish superseded creations and cancellation before another create can reuse their ID.
            const created = await request("/api/indicator-stats/jobs", { method: "POST", body: { ...context, refresh, consumer: "industry-breadth" } });
            if (version !== generation) { if (["queued", "running"].includes(created.status)) await cancel(created.id); return; }
            observe(created, version).catch(error => fail(error, version));
          }).catch(error => fail(error, version));
        }
      };
    }
  };
})();
