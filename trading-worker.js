"use strict";
importScripts("indicator-parameters.js", "chart-indicators.js", "trading-engine.js");
self.onmessage = event => {
  try {
    const searching = ["search", "batch"].includes(event.data.mode);
    const iterator = self.KlineTradingEngine[({ search: "searchStrategies", batch: "batchStrategies", compare: "compareStrategies" })[event.data.mode] || "simulate"](event.data.input); let step;
    do { step = iterator.next(); if (!step.done) self.postMessage({ id: event.data.id, progress: step.value }); } while (!step.done);
    self.postMessage({ id: event.data.id, [event.data.mode === "compare" ? "comparison" : searching ? "optimization" : "result"]: step.value });
  } catch (error) { self.postMessage({ id: event.data.id, error: error.message }); }
};
