"use strict";
importScripts("indicator-parameters.js", "chart-indicators.js", "trading-engine.js");
self.onmessage = event => {
  try {
    const searching = ["search", "batch"].includes(event.data.mode);
    const iterator = self.KlineTradingEngine[({ search: "searchStrategies", batch: "batchStrategies", compare: "compareStrategies" })[event.data.mode] || "simulate"](event.data.input); let step;
    const now = () => typeof performance === "undefined" ? Date.now() : performance.now();
    let lastProgress = -Infinity, lastStage = null;
    do {
      step = iterator.next();
      if (!step.done) {
        const stamp = now(), progress = step.value;
        if (progress.stage !== lastStage || progress.processed === progress.total || stamp - lastProgress >= 80) {
          self.postMessage({ id: event.data.id, progress }); lastProgress = stamp; lastStage = progress.stage;
        }
      }
    } while (!step.done);
    self.postMessage({ id: event.data.id, [event.data.mode === "compare" ? "comparison" : searching ? "optimization" : "result"]: step.value });
  } catch (error) { self.postMessage({ id: event.data.id, error: error.message }); }
};
