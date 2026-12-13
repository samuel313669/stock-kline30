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
  const FAVORITE_GROUPS_KEY = "kline30.favorite-groups.v2", LEGACY_FAVORITES_KEY = "kline30.favorites.v1";
  const validStockKey = key => typeof key === "string" && /^\d{6}$/.test(key);
  const validFavoriteKey = key => validStockKey(key) || typeof key === "string" && /^(?:index-(?:sh|sz|bj)-\d{6}|index-industry-(?:equal|median)-[XT]\d+|index-custom-equal-bank-(?:resonance|opposite|remainder))$/.test(key);
  const validGroup = index => Number.isInteger(index) && index >= 0 && index < 9;
  class FavoriteGroupStore {
    constructor(storage) {
      this.storage = storage; this.available = Boolean(storage); this.initialized = false; this.active = 0; this.undoState = null;
      this.groups = Array.from({ length: 9 }, (_, i) => ({ name: `自选${i + 1}`, members: new Set() }));
      try {
        const value = JSON.parse(storage?.getItem(FAVORITE_GROUPS_KEY) || "null");
        if (value?.version === 2 && validGroup(value.active) && Array.isArray(value.groups) && value.groups.length === 9
            && value.groups.every(group => typeof group?.name === "string" && group.name.trim().length > 0 && group.name.length <= 20
              && Array.isArray(group.codes) && group.codes.every(validFavoriteKey))) {
          this.active = value.active;
          this.groups = value.groups.map(group => ({ name: group.name.trim(), members: new Set(group.codes) }));
          this.initialized = value.initialized !== false || this.groups[0].members.size > 0; return;
        }
      } catch { /* Try the original watchlist when grouped settings are invalid. */ }
      try {
        const legacy = JSON.parse(storage?.getItem(LEGACY_FAVORITES_KEY) || "null");
        if (Array.isArray(legacy) && legacy.every(validStockKey)) {
          this.groups[0].members = new Set(legacy); this.initialized = true;
        }
      } catch { /* A new browser can import the local Tongdaxin watchlist. */ }
    }
    get current() { return this.groups[this.active]; }
    serialize() { return { version: 2, active: this.active, initialized: this.initialized, groups: this.groups.map(group => ({ name: group.name, codes: [...group.members] })) }; }
    persist(initialize = this.active === 0) {
      if (initialize) this.initialized = true;
      try {
        if (!this.storage) throw new Error("No storage");
        this.storage.setItem(FAVORITE_GROUPS_KEY, JSON.stringify(this.serialize()));
        this.storage.setItem(LEGACY_FAVORITES_KEY, JSON.stringify([...this.groups[0].members].filter(validStockKey)));
        this.available = true;
      } catch { this.available = false; }
    }
    select(index) { if (!validGroup(index)) throw new Error("请选择自选1至自选9中的分组。"); this.active = index; this.persist(false); }
    remember() { this.undoState = this.serialize().groups; }
    seed(keys) {
      if (this.initialized) return;
      this.groups[0].members = new Set(keys.filter(validStockKey));
      // Undo a manual edit without removing a later automatic first-group import.
      if (this.undoState) this.undoState[0].codes = [...this.groups[0].members];
      this.persist(true);
    }
    rename(name) {
      name = name.trim();
      if (!name || name.length > 20) throw new Error("组名须为1至20个字符。");
      if (this.groups.some((group, i) => i !== this.active && group.name === name)) throw new Error("其他自选组已使用此名称。");
      if (name === this.current.name) return;
      this.remember(); this.current.name = name; this.persist(false);
    }
    add(keys) {
      const unique = [...new Set(keys.filter(validFavoriteKey))], added = unique.filter(key => !this.current.members.has(key));
      if (added.length) { this.remember(); for (const key of added) this.current.members.add(key); this.persist(); }
      return { added: added.length, existing: unique.length - added.length };
    }
    remove(keys) {
      const selected = [...new Set(keys)].filter(key => this.current.members.has(key));
      if (selected.length) { this.remember(); for (const key of selected) this.current.members.delete(key); this.persist(); }
      return selected.length;
    }
    transfer(keys, target, move) {
      if (!validGroup(target) || target === this.active) throw new Error("请选择其他自选组作为目标。");
      const selected = [...new Set(keys)].filter(key => this.current.members.has(key));
      const added = selected.filter(key => !this.groups[target].members.has(key));
      if (added.length || move && selected.length) {
        this.remember();
        for (const key of selected) { this.groups[target].members.add(key); if (move) this.current.members.delete(key); }
        this.persist(this.active === 0 || target === 0);
      }
      return { count: selected.length, added: added.length, existing: selected.length - added.length };
    }
    undo() {
      if (!this.undoState) return false;
      this.groups = this.undoState.map(group => ({ name: group.name, members: new Set(group.codes) }));
      this.undoState = null; this.persist(); return true;
    }
  }
  function resolveFavoriteInput(text, stocks) {
    const stocksOnly = stocks.every(stock => validStockKey(stock.key));
    const normalize = value => String(value).normalize("NFKC").toUpperCase().replace(/\s+/g, "");
    const byKey = new Map(), byCode = new Map(), byName = new Map();
    const addMatch = (map, value, stock) => { const matches = map.get(value) || []; matches.push(stock); map.set(value, matches); };
    const ambiguous = (matches, field) => ({ reason: `${field}对应多个对象，请使用带市场的代码或对象标识`, candidates: matches.map(stock => stock.key) });
    let maxWords = 1;
    for (const stock of stocks) {
      if (!validFavoriteKey(stock.key)) continue;
      byKey.set(normalize(stock.key), stock);
      const code = /^(\d{6})\.(SH|SZ|BJ)$/.exec(normalize(stock.code));
      if (code) addMatch(byCode, code[1], stock);
      for (const name of new Set([stock.name, ...(stock.aliases || [])].map(normalize))) addMatch(byName, name, stock);
      maxWords = Math.max(maxWords, ...[stock.name, ...(stock.aliases || [])].map(name => String(name).trim().split(/\s+/).length));
    }
    const resolve = token => {
      const value = normalize(token), code = /^(?:(SH|SZ|BJ)[.:]?)?(\d{6})(?:[.:](SH|SZ|BJ))?$/.exec(value);
      if (!validStockKey(value) && byKey.has(value)) return { stock: byKey.get(value) };
      if (code) {
        const matches = byCode.get(code[2]) || [], market = code[1] || code[3];
        if (!matches.length) return { reason: stocksOnly ? "股票代码不在当前目录" : "代码不在当前目录" };
        if (code[1] && code[3] && code[1] !== code[3]) return { reason: "代码与市场不匹配" };
        const candidates = market ? matches.filter(stock => String(stock.code).toUpperCase().endsWith("." + market)) : matches;
        return candidates.length === 1 ? { stock: candidates[0] } : candidates.length > 1 ? ambiguous(candidates, "代码") : { reason: "代码与市场不匹配" };
      }
      const matches = byName.get(value) || [];
      return matches.length === 1 ? { stock: matches[0] } : matches.length > 1
        ? { reason: stocksOnly ? "名称对应多只股票，请使用代码" : "名称对应多个对象，请使用带市场的代码或对象标识", candidates: matches.map(stock => stock.synthetic ? stock.key : stock.code) }
        : { reason: stocksOnly ? "股票名称未匹配，请使用完整名称或代码" : "名称未匹配，请使用完整名称或代码" };
    };
    const matches = [], issues = [], seen = new Set();
    let duplicates = 0;
    const accept = (token, result) => {
      if (!result.stock) { issues.push({ token, ...result }); return; }
      if (seen.has(result.stock.key)) { duplicates++; return; }
      seen.add(result.stock.key); matches.push(result.stock);
    };
    for (const chunk of String(text).normalize("NFKC").split(/[\r\n,;、|\t]+/).map(value => value.trim()).filter(Boolean)) {
      const whole = resolve(chunk);
      if (whole.stock || whole.candidates || !/\s/.test(chunk)) { accept(chunk, whole); continue; }
      const tokens = chunk.split(/\s+/);
      for (let i = 0; i < tokens.length;) {
        let count = 1, result = resolve(tokens[i]);
        for (let length = Math.min(maxWords, tokens.length - i); length > 1; length--) {
          const combined = resolve(tokens.slice(i, i + length).join(" "));
          if (combined.stock || combined.candidates) { count = length; result = combined; break; }
        }
        accept(tokens.slice(i, i + count).join(" "), result); i += count;
      }
    }
    return { matches, codes: matches.map(stock => stock.key), duplicates, issues };
  }
  function createFavoriteManager({ dialog, store, getStocks, getIndices = () => [], getIndexState = () => ({ status: "ready" }), loadIndices, onChange, onOpen }) {
    dialog.innerHTML = `<div class="section-heading"><h2 id="favorite-manager-title">管理自选 · 9个组</h2><button type="button" class="btn" data-favorite-close>关闭</button></div>
      <div class="favorite-manager-group"><label>当前组<select data-favorite-manager-group aria-label="管理的自选组"></select></label><label>组名<input data-favorite-group-name maxlength="20" aria-label="自选组名称"></label><button type="button" class="btn" data-favorite-rename>保存组名</button></div>
      <p class="section-note" data-favorite-manager-status role="status" aria-live="polite"></p>
      <section class="favorite-batch"><h3>添加股票 / 指数</h3><div class="favorite-add-controls"><label>浏览对象类型<select data-favorite-add-type><option value="stocks">股票</option><option value="marketIndices">大盘指数</option><option value="industryIndices">行业指数</option><option value="conceptIndices">概念指数</option><option value="customIndices">自定义指数</option></select></label><label data-favorite-industry-type-label hidden>行业指数类型<select data-favorite-industry-type><option value="original">原始</option><option value="equal">行业等权</option><option value="median">行业中位数</option></select></label></div>
      <div class="favorite-manager-actions"><p class="section-note" data-favorite-index-status role="status" aria-live="polite"></p><button type="button" class="text-button" data-favorite-index-refresh>刷新指数目录</button></div>
      <div data-favorite-index-picker hidden><input type="search" data-favorite-index-search aria-label="搜索可添加指数" placeholder="名称 / 代码 / 拼音 / 首字母" autocomplete="off"><div class="favorite-index-list" data-favorite-index-list></div></div>
      <label for="favorite-batch-input" data-favorite-batch-label>股票 / 指数代码、完整名称或别名（自动识别）</label><textarea id="favorite-batch-input" data-favorite-batch-input rows="3" placeholder="000001.SZ，600519.SH，平安银行，创业等权\n支持空格、逗号、分号或换行分隔；自动去重"></textarea><div class="favorite-manager-actions"><button type="button" class="btn" data-favorite-batch-preview>预览名单</button><button type="button" class="btn" data-favorite-batch-add>加入本组</button></div><div class="favorite-batch-result" data-favorite-batch-result role="status" aria-live="polite"></div></section>
      <section class="favorite-members"><div class="favorite-manager-actions"><h3 data-favorite-member-count>组内对象</h3><button type="button" class="btn" data-favorite-clear>清空本组</button><button type="button" class="btn" data-favorite-undo>撤销上次修改</button></div><input type="search" data-favorite-member-search aria-label="搜索组内股票或指数" placeholder="搜索组内名称或代码"><label class="favorite-select-all"><input type="checkbox" data-favorite-select-all>全选当前搜索结果<span data-favorite-selected-count></span></label><div class="favorite-member-list" data-favorite-member-list></div><div class="favorite-manager-actions"><label>目标组<select data-favorite-target aria-label="移动或复制的目标组"></select></label><button type="button" class="btn" data-favorite-move>移动</button><button type="button" class="btn" data-favorite-copy>复制</button><button type="button" class="btn" data-favorite-remove>移除选中</button></div></section>`;
    const el = name => dialog.querySelector(`[data-favorite-${name}]`);
    const selected = new Set();
    let visibleKeys = [], source = store.active, opener = null, batchVersion = 0, batchPending = false;
    const unitFor = keys => [...keys].some(key => !validStockKey(key)) ? "项" : "只";
    const catalog = () => [...getStocks(), ...getIndices()];
    const typeLabel = stock => validStockKey(stock.key) ? "股票" : stock.category === "概念" ? "概念指数" : stock.category === "自定义" ? "自定义指数" : ["行业", "行业（旧版）"].includes(stock.category) ? "行业指数" : "大盘指数";
    function pickerCatalog() {
      const type = el("add-type").value;
      return type === "stocks" ? getStocks() : getIndices().filter(index => type === "industryIndices"
        ? ["行业", "行业（旧版）"].includes(index.category) && (el("industry-type").value === "original" ? !index.synthetic : index.calculationMethod === el("industry-type").value)
        : type === "conceptIndices" ? index.category === "概念"
          : type === "customIndices" ? index.category === "自定义"
            : ["主要指数", "沪市指数", "深市指数", "北证指数"].includes(index.category));
    }
    function renderIndexPicker() {
      const type = el("add-type").value, indexList = type !== "stocks", state = getIndexState();
      el("index-picker").hidden = !indexList; el("industry-type-label").hidden = type !== "industryIndices";
      el("batch-preview").disabled = el("batch-add").disabled = !getStocks().length || batchPending;
      el("index-refresh").disabled = state.status === "loading";
      el("index-status").textContent = state.status === "loading" ? "正在读取指数目录…批量预览和添加将等待完整目录。"
        : state.status === "error" ? "指数目录读取失败：" + state.error + "；输入和名单已保留，请刷新指数目录后重试。"
          : "批量输入自动识别股票、大盘及行业指数；浏览对象类型仅筛选下方列表。";
      if (!indexList) return;
      const query = SearchUtils.normalizeSearch(el("index-search").value);
      const matches = state.status === "ready" ? pickerCatalog().filter(stock => SearchUtils.matchesSearch(stock, query, ["name", "code", "key", "aliases", "searchKeys"])) : [];
      if (state.status === "ready") el("index-status").textContent += ` ${matches.length}项 · 点击加入${store.current.name}`;
      el("index-list").replaceChildren(...matches.map(stock => {
        const row = document.createElement("div"), label = document.createElement("span"), button = document.createElement("button");
        row.className = "favorite-index-row"; label.textContent = `${stock.name} · ${stock.code}`;
        button.type = "button"; button.className = "btn"; button.dataset.favoriteAddKey = stock.key;
        button.disabled = store.current.members.has(stock.key); button.textContent = button.disabled ? "已加入" : "加入";
        button.setAttribute("aria-label", `${button.textContent}${stock.name} ${stock.code}`);
        row.append(label, button); return row;
      }));
      if (!matches.length && state.status === "ready") {
        const empty = document.createElement("p"); empty.className = "section-note";
        empty.textContent = query ? "没有匹配的指数。" : "当前目录暂无此类指数，请刷新目录或更新通达信板块数据。"; el("index-list").append(empty);
      }
    }
    function note(message) { el("manager-status").textContent = message + (store.available ? "" : " 浏览器无法保存，本次页面仍可使用。"); }
    function selectionChanged() {
      el("selected-count").textContent = `已选${selected.size}${unitFor(selected)}`;
      for (const key of ["move", "copy", "remove"]) el(key).disabled = !selected.size;
      el("select-all").checked = visibleKeys.length > 0 && visibleKeys.every(key => selected.has(key));
      el("select-all").indeterminate = visibleKeys.some(key => selected.has(key)) && !el("select-all").checked;
      el("select-all").disabled = !visibleKeys.length;
    }
    function render() {
      if (source !== store.active) { cancelBatch(); selected.clear(); source = store.active; el("member-search").value = ""; }
      for (const key of [...selected]) if (!store.current.members.has(key)) selected.delete(key);
      const target = Number(el("target").value);
      el("manager-group").replaceChildren(...store.groups.map((group, i) => new Option(`${i + 1} · ${group.name}（${group.members.size}）`, String(i))));
      el("manager-group").value = String(store.active); el("group-name").value = store.current.name;
      el("target").replaceChildren(...store.groups.flatMap((group, i) => i === store.active ? [] : [new Option(`${i + 1} · ${group.name}（${group.members.size}）`, String(i))]));
      if (target !== store.active && validGroup(target)) el("target").value = String(target);
      el("member-count").textContent = `组内对象 · ${store.current.members.size}${unitFor(store.current.members)}`;
      el("clear").disabled = !store.current.members.size; el("undo").disabled = !store.undoState;
      const byKey = new Map(catalog().map(stock => [stock.key, stock])), query = el("member-search").value.normalize("NFKC").trim().toUpperCase();
      visibleKeys = [...store.current.members].filter(key => !query || `${key} ${byKey.get(key)?.name || ""} ${byKey.get(key)?.code || ""}`.normalize("NFKC").toUpperCase().includes(query));
      const rows = visibleKeys.map(key => {
        const stock = byKey.get(key), row = document.createElement("label"), checkbox = document.createElement("input"), label = document.createElement("span");
        row.className = "favorite-member-row"; checkbox.type = "checkbox"; checkbox.dataset.favoriteMember = key; checkbox.checked = selected.has(key);
        label.textContent = stock ? `${stock.name} · ${stock.code} · ${typeLabel(stock)}` : `${key} · ${!validStockKey(key) && getIndexState().status !== "ready" ? "指数目录尚未读取成功" : "暂不在当前目录"}`;
        row.append(checkbox, label); return row;
      });
      if (!rows.length) { const empty = document.createElement("p"); empty.className = "section-note"; empty.textContent = query ? "组内没有匹配对象。" : "本组暂无股票或指数，可在上方添加。"; rows.push(empty); }
      el("member-list").replaceChildren(...rows); selectionChanged();
      renderIndexPicker();
    }
    function changed(message) { onChange(); render(); note(message); }
    function cancelBatch() {
      batchVersion++; batchPending = false; el("batch-result").replaceChildren(); renderIndexPicker();
    }
    async function showBatch(add) {
      if (el("batch-add").disabled) return;
      const version = ++batchVersion, group = store.active, input = el("batch-input").value;
      const current = () => version === batchVersion && dialog.open && group === store.active && input === el("batch-input").value;
      if (getIndexState().status !== "ready") {
        batchPending = true; renderIndexPicker();
        el("batch-result").textContent = "正在等待完整指数目录…";
        try {
          if (getIndexState().status !== "error") await loadIndices?.();
        } catch { /* Report the directory failure below without resolving incomplete input. */ }
        if (!current()) return;
        batchPending = false; renderIndexPicker();
        if (getIndexState().status !== "ready") {
          el("batch-result").textContent = "指数目录读取失败；输入和名单已保留，请刷新指数目录后重新预览或添加。";
          return;
        }
      }
      if (!current()) return;
      const result = resolveFavoriteInput(input, catalog()), unit = unitFor(result.codes);
      const counts = add ? store.add(result.codes) : { added: result.codes.filter(key => !store.current.members.has(key)).length, existing: result.codes.filter(key => store.current.members.has(key)).length };
      if (add && counts.added) changed(`已向${store.current.name}添加${counts.added}${unit}。`);
      const root = el("batch-result"), summary = document.createElement("p");
      summary.textContent = `${add ? "新增" : "可新增"}${counts.added}${unit} · 组内已有${counts.existing}${unit} · 输入重复${result.duplicates}项 · 未匹配${result.issues.length}项`;
      const list = document.createElement("ul");
      for (const issue of result.issues) { const item = document.createElement("li"); item.textContent = `${issue.token}：${issue.reason}${issue.candidates ? "（" + issue.candidates.join("、") + "）" : ""}`; list.append(item); }
      const matched = document.createElement("p"); matched.textContent = result.matches.length ? "匹配名单：" + result.matches.map(stock => stock.name + " " + stock.code).join("、") : "未识别到可添加的对象。";
      root.replaceChildren(summary, list, matched);
    }
    el("manager-group").addEventListener("change", () => { store.select(Number(el("manager-group").value)); changed(`当前组：${store.current.name}`); });
    el("rename").addEventListener("click", () => { try { store.rename(el("group-name").value); changed("组名已保存。"); } catch (error) { note(error.message); } });
    el("batch-preview").addEventListener("click", () => showBatch(false));
    el("batch-add").addEventListener("click", () => showBatch(true));
    el("batch-input").addEventListener("input", cancelBatch);
    for (const key of ["add-type", "industry-type"]) el(key).addEventListener("change", () => {
      if (el("add-type").value !== "stocks" && getIndexState().status === "idle") loadIndices?.();
      renderIndexPicker();
    });
    el("index-search").addEventListener("input", renderIndexPicker);
    el("index-refresh").addEventListener("click", () => loadIndices?.());
    el("index-list").addEventListener("click", event => {
      const button = event.target.closest("[data-favorite-add-key]"), key = button?.dataset.favoriteAddKey;
      if (!key || button.disabled || getIndexState().status !== "ready" || !pickerCatalog().some(stock => stock.key === key)) return;
      const stock = pickerCatalog().find(stock => stock.key === key);
      store.add([key]); changed(`已加入${stock.name} · ${store.current.name}`);
      el("index-list").querySelector(`[data-favorite-add-key="${key}"]`)?.focus({ preventScroll: true });
    });
    el("member-search").addEventListener("input", render);
    el("member-list").addEventListener("change", event => { const key = event.target.dataset.favoriteMember; if (!key) return; if (event.target.checked) selected.add(key); else selected.delete(key); selectionChanged(); });
    el("select-all").addEventListener("change", () => { for (const key of visibleKeys) { if (el("select-all").checked) selected.add(key); else selected.delete(key); } render(); });
    el("remove").addEventListener("click", () => { const unit = unitFor(selected); changed(`已移除${store.remove([...selected])}${unit}，可撤销。`); });
    for (const mode of ["move", "copy"]) el(mode).addEventListener("click", () => {
      try {
        const target = Number(el("target").value), unit = unitFor(selected), result = store.transfer([...selected], target, mode === "move");
        selected.clear(); changed(`已${mode === "move" ? "移动" : "复制"}${result.count}${unit}到${store.groups[target].name}；目标组新增${result.added}${unit}，已存在${result.existing}${unit}。`);
      } catch (error) { note(error.message); }
    });
    el("clear").addEventListener("click", () => { const unit = unitFor(store.current.members); changed(`已清空${store.current.name}的${store.remove([...store.current.members])}${unit}，可撤销。`); });
    el("undo").addEventListener("click", () => { if (store.undo()) changed("已撤销上次修改。"); });
    el("close").addEventListener("click", () => { cancelBatch(); dialog.close(); });
    dialog.addEventListener("close", () => { cancelBatch(); opener?.focus({ preventScroll: true }); });
    dialog.addEventListener("cancel", cancelBatch);
    return { open(origin) { cancelBatch(); opener = origin; selected.clear(); onOpen?.(); render(); note("股票、大盘指数和行业指数可混合加入；同一对象可加入多个组。"); dialog.showModal(); if (getIndexState().status === "idle") loadIndices?.(); }, sync: render };
  }
  const favoriteGroups = { Store: FavoriteGroupStore, resolveInput: resolveFavoriteInput, createManager: createFavoriteManager };
  if (typeof window !== "undefined") { window.createResearchTools = createResearchTools; window.KlineSchemeStore = SchemeStore; window.KlineFavoriteGroups = favoriteGroups; }
  if (typeof module !== "undefined") module.exports = { SchemeStore, FavoriteGroupStore, resolveFavoriteInput };
})();
