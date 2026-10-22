"use strict";
(() => {
  const cancelled = () => Object.assign(new Error("请求已取消。"), { name: "AbortError", cancelled: true });
  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
    return value;
  }
  function createClient({ base = "", fetchImpl = globalThis.fetch, timeout = 45000, concurrency = 6 } = {}) {
    const pending = new Map(), queue = [];
    let active = 0;
    function pump() {
      while (active < concurrency && queue.length) {
        const job = queue.shift();
        if (!job.subscribers.size) continue;
        job.active = true; active++;
        (async () => {
          try {
            const response = await fetchImpl(base + job.path, { method: job.method, signal: job.controller.signal,
              ...(job.keepalive ? { keepalive: true } : {}),
              cache: "no-store", ...(job.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(job.body) }) });
            if (!response.ok) {
              let data; try { data = await response.json(); } catch { data = {}; }
              throw Object.assign(new Error(data.error || "行情服务请求失败。"), { status: response.status });
            }
            const data = job.kind === "blob" ? await response.blob() : await response.json();
            for (const subscriber of [...job.subscribers]) subscriber.finish(null, data);
          } catch (error) {
            if (error.name === "AbortError") error = cancelled();
            else if (error instanceof TypeError || error instanceof SyntaxError) error = new Error("无法连接行情服务。请检查本机服务是否正在运行。");
            for (const subscriber of [...job.subscribers]) subscriber.finish(error);
          } finally {
            if (pending.get(job.identity) === job) pending.delete(job.identity);
            active--; pump();
          }
        })();
      }
    }
    function request(path, options = {}) {
      if (options.signal?.aborted) return Promise.reject(cancelled());
      const method = options.method || "GET", kind = options.responseKind || "json";
      const identity = JSON.stringify([method, path, stable(options.body), kind, Boolean(options.keepalive)]);
      let job = pending.get(identity);
      if (!job) {
        job = { path, method, kind, identity, body: options.body, keepalive: Boolean(options.keepalive), controller: new AbortController(), subscribers: new Set() };
        pending.set(identity, job); queue.push(job);
      }
      const promise = new Promise((resolve, reject) => {
        let done = false;
        const subscriber = { finish(error, value) {
          if (done) return;
          done = true; clearTimeout(timer); options.signal?.removeEventListener("abort", abort);
          job.subscribers.delete(subscriber);
          if (error) reject(error); else resolve(value);
          if (!job.subscribers.size) {
            if (pending.get(identity) === job) pending.delete(identity);
            job.controller.abort();
          }
        } };
        const abort = () => subscriber.finish(cancelled());
        const timer = setTimeout(() => subscriber.finish(Object.assign(new Error("行情请求超时，请稍后重试。"), { timeout: true })), timeout);
        job.subscribers.add(subscriber);
        options.signal?.addEventListener("abort", abort, { once: true });
      });
      pump(); return promise;
    }
    return { request, get pendingCount() { return pending.size; } };
  }
  const api = { createClient, stable };
  if (typeof window !== "undefined") window.KlineRequests = api;
  if (typeof module !== "undefined") module.exports = api;
})();
