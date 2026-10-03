"use strict";
window.KlineExports = {
  async download(request, type, query, signal) {
    const frozen = JSON.parse(JSON.stringify(query));
    const blob = await request("/api/exports/csv", { method: "POST", body: { type, query: frozen }, responseKind: "blob", signal });
    if (signal?.aborted) return;
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = `kline30-${type}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  }
};
