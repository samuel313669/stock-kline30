"use strict";
(() => {
  const key = "kline30.research-schemes.v1";
  class SchemeStore {
    constructor(storage) {
      this.storage = storage; this.available = Boolean(storage); this.records = [];
      try {
        const value = JSON.parse(storage?.getItem(key) || "[]");
        if (Array.isArray(value)) this.records = value.filter(record => record?.version === 1 && typeof record.id === "string"
          && typeof record.name === "string" && record.name.length <= 50 && /^\d{4}$/.test(record.year)
          && record.settings && typeof record.settings === "object" && !Array.isArray(record.settings));
      } catch { this.available = false; }
    }
    persist() {
      try { if (!this.storage) throw new Error("No storage"); this.storage.setItem(key, JSON.stringify(this.records)); this.available = true; }
      catch { this.available = false; }
    }
    save({ id, name, year, settings }) {
      name = name.trim();
      if (!name || name.length > 50) throw new Error("方案名称须为1至50个字符。");
      if (!/^\d{4}$/.test(String(year)) || !settings || typeof settings !== "object") throw new Error("方案设置无效。");
      if (!id && this.records.length >= 100) throw new Error("已保存100个方案，请删除不再使用的方案。");
      const existing = this.records.find(record => record.id === id), stamp = new Date().toISOString();
      const record = { version: 1, id: existing?.id || globalThis.crypto.randomUUID(), name, year: String(year),
        createdAt: existing?.createdAt || stamp, updatedAt: stamp, settings: JSON.parse(JSON.stringify(settings)) };
      this.records = [record, ...this.records.filter(item => item.id !== record.id)]; this.persist(); return record;
    }
    remove(id) { this.records = this.records.filter(record => record.id !== id); this.persist(); }
    get(id) { const value = this.records.find(record => record.id === id); return value && JSON.parse(JSON.stringify(value)); }
  }
  function createResearchTools({ root, capture, validate, restore, year }) {
    let storage; try { storage = localStorage; } catch { storage = null; }
    const store = new SchemeStore(storage);
    root.innerHTML = '<label>研究方案<select class="scheme-list" aria-label="选择研究方案"></select></label><label>名称<input class="scheme-name" aria-label="研究方案名称" maxlength="50" placeholder="为当前研究命名"></label><button class="btn scheme-save" type="button">保存 / 覆盖</button><button class="btn scheme-restore" type="button">恢复方案</button><button class="btn scheme-delete" type="button">删除方案</button><p class="scheme-status section-note" role="status" aria-live="polite"></p>';
    const el = name => root.querySelector(".scheme-" + name);
    let restoring = false;
    function render(selected = el("list").value) {
      el("list").replaceChildren(new Option("新方案", ""), ...store.records.map(record => new Option(`${record.name} · ${record.year}`, record.id)));
      el("list").value = selected;
      el("restore").disabled = el("delete").disabled = !selected || restoring;
    }
    const note = text => { el("status").textContent = text + (store.available ? "" : " 浏览器无法保存，方案仅保留在本次页面内。"); };
    el("list").addEventListener("change", () => { el("name").value = store.get(el("list").value)?.name || ""; render(); });
    el("save").addEventListener("click", () => {
      try { const record = store.save({ id: el("list").value, name: el("name").value, year, settings: capture() }); render(record.id); note("已保存当前已应用设置，恢复时按当前数据重新计算。"); }
      catch (error) { note(error.message); }
    });
    el("restore").addEventListener("click", async () => {
      const record = store.get(el("list").value); if (!record) return;
      restoring = true; el("save").disabled = true; render();
      try {
        if (record.year !== String(year)) throw new Error(`方案属于${record.year}年，当前仅支持${year}年行情。`);
        await validate(record.settings); await restore(record.settings); note("方案已恢复，正在按当前目录、自选和行情重新计算。");
      } catch (error) { note(error.message); }
      finally { restoring = false; el("save").disabled = false; render(); }
    });
    el("delete").addEventListener("click", () => { store.remove(el("list").value); render(""); el("name").value = ""; note("方案已删除。"); });
    render(); if (!store.available) note("");
    return { store };
  }
  if (typeof window !== "undefined") { window.createResearchTools = createResearchTools; window.KlineSchemeStore = SchemeStore; }
  if (typeof module !== "undefined") module.exports = { SchemeStore };
})();
