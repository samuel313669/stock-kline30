(() => {
  "use strict";

  window.createGlobalStockSearch = ({ root, getInstruments, getFavorites, toggleFavorite, getSummary,
    typeLabel, catalogStatus, ensureCatalog, retryCatalog, onConfirm, onCommand, commands = [], onVisibilityChange, restoreFocus, keysEnabled }) => {
    const input = root.querySelector("#global-stock-search-input"), list = root.querySelector("#global-stock-results");
    const status = root.querySelector("#global-stock-status"), retry = root.querySelector("#global-search-retry");
    const previous = root.querySelector("#global-search-prev"), next = root.querySelector("#global-search-next");
    const home = document.createComment("global-stock-search-home"); root.before(home);
    let matches = [], commandMatches = [], selected = -1, page = 0, origin = null, composing = false;
    const pageSize = 60;
    const panel = window.createStockSearchWindow({ root, prefix: "global-search-window", name: "键盘精灵",
      storageKey: "kline30.global-search-window.v1", floatingOnly: true, initialAnchor: "center",
      listSelector: "#global-stock-results", close: () => close() });

    function mount() {
      if (composing) return;
      const parent = document.fullscreenElement;
      const focused = root.contains(document.activeElement), target = document.activeElement;
      if (!root.hidden && parent && !parent.contains(root)) parent.append(root);
      else if ((root.hidden || !parent) && root.parentNode !== home.parentNode) home.after(root);
      if (focused) target.focus({ preventScroll: true });
      panel.sync();
    }
    function render(reset = false) {
      if (root.hidden) return;
      const trimmed = input.value.trim();
      const commandMode = trimmed.startsWith(".");
      if (commandMode) {
        const needle = trimmed.slice(1).trim();
        commandMatches = commands.filter(cmd => !needle || cmd.number.startsWith(needle) || cmd.label.includes(needle));
        matches = [];
        selected = reset ? (commandMatches.length ? 0 : -1) : Math.max(0, Math.min(commandMatches.length - 1, selected));
        if (!commandMatches.length) selected = -1;
        list.replaceChildren();
        commandMatches.forEach((cmd, index) => {
          const row = document.createElement("div"); row.className = "global-search-row";
          const button = document.createElement("button"); button.type = "button"; button.className = "global-stock-result global-command-result";
          button.id = "global-stock-option-" + index; button.dataset.command = cmd.number;
          button.setAttribute("role", "option"); button.setAttribute("aria-selected", String(index === selected));
          const name = document.createElement("strong"); name.textContent = `.${cmd.number} · ${cmd.label}`;
          const code = document.createElement("span"); code.className = "global-search-identity";
          code.textContent = "工作台快捷跳转";
          const value = document.createElement("span"); value.className = "global-search-value"; value.textContent = "Enter";
          button.append(name, code, value);
          button.addEventListener("click", () => confirm(index));
          row.append(button); list.append(row);
        });
        status.textContent = commandMatches.length ? "快捷命令：↑↓选择，Enter 直接切换工作台或列表分类。" : "未找到匹配的工作台命令（支持 .1 ~ .9）。";
        retry.hidden = true;
        root.querySelector("#global-stock-count").textContent = String(commandMatches.length);
        root.querySelector("#global-search-page").textContent = "1 / 1";
        previous.disabled = true; next.disabled = true;
        if (selected >= 0) input.setAttribute("aria-activedescendant", "global-stock-option-" + selected);
        else input.removeAttribute("aria-activedescendant");
        panel.sync();
        return;
      }
      commandMatches = [];
      const query = SearchUtils.normalizeSearch(input.value), highlighted = reset ? null : matches[selected]?.key;
      const favorites = getFavorites();
      matches = query ? getInstruments().filter(stock => SearchUtils.matchesSearch(stock, query))
        .sort((a, b) => Number(favorites.has(b.key)) - Number(favorites.has(a.key))) : [];
      selected = reset ? (matches.length ? 0 : -1) : Math.max(0, matches.findIndex(stock => stock.key === highlighted));
      if (!matches.length) selected = -1;
      const pages = Math.max(1, Math.ceil(matches.length / pageSize));
      page = reset ? 0 : Math.min(page, pages - 1);
      if (selected >= 0 && Math.floor(selected / pageSize) !== page) selected = page * pageSize;
      list.replaceChildren();
      for (const [offset, stock] of matches.slice(page * pageSize, (page + 1) * pageSize).entries()) {
        const index = page * pageSize + offset;
        const row = document.createElement("div"); row.className = "global-search-row";
        const button = document.createElement("button"); button.type = "button"; button.className = "global-stock-result";
        button.id = "global-stock-option-" + index; button.dataset.key = stock.key;
        button.setAttribute("role", "option"); button.setAttribute("aria-selected", String(index === selected));
        const name = document.createElement("strong"); name.textContent = stock.name;
        const code = document.createElement("span"); code.className = "global-search-identity";
        code.textContent = stock.code + " · " + typeLabel(stock);
        const value = document.createElement("span"); value.className = "global-search-value";
        const summary = getSummary(stock.key);
        value.textContent = Number.isFinite(summary?.close) ? summary.close.toFixed(2) : "—";
        value.title = Number.isFinite(summary?.close) ? "已加载的最新值" : "尚无已加载价格";
        button.append(name, code, value);
        button.addEventListener("click", () => confirm(index));
        const favorite = document.createElement("button"); favorite.type = "button"; favorite.className = "favorite-toggle";
        favorite.dataset.favoriteKey = stock.key; favorite.textContent = favorites.has(stock.key) ? "★" : "☆";
        favorite.setAttribute("aria-pressed", String(favorites.has(stock.key)));
        favorite.setAttribute("aria-label", (favorites.has(stock.key) ? "取消收藏 " : "收藏 ") + stock.name + " " + stock.code);
        favorite.addEventListener("click", () => {
          toggleFavorite(stock.key); render();
          // Rerendering replaces the button; retain keyboard access to the same favorite.
          list.querySelector(`[data-favorite-key="${stock.key}"]`)?.focus({ preventScroll: true });
        });
        row.append(button, favorite); list.append(row);
      }
      const catalog = catalogStatus();
      const incomplete = catalog.state === "error" ? " · 目录未完整：指数目录读取失败（" + catalog.error + "）"
        : catalog.state !== "ready" ? " · 正在补充指数目录，先显示股票结果" : "";
      status.textContent = !query ? "输入名称、代码、拼音或首字母，搜索全部股票和指数。"
        : (matches.length ? "找到 " + matches.length + " 项 · 收藏优先 · ↑↓仅高亮，Enter确认" : catalog.state === "ready"
          ? "全局没有匹配的股票或指数" : "股票无匹配") + incomplete;
      retry.hidden = !query || catalog.state !== "error";
      root.querySelector("#global-stock-count").textContent = String(matches.length);
      root.querySelector("#global-search-page").textContent = (page + 1) + " / " + pages;
      previous.disabled = page === 0; next.disabled = page === pages - 1;
      if (selected >= 0) input.setAttribute("aria-activedescendant", "global-stock-option-" + selected);
      else input.removeAttribute("aria-activedescendant");
      panel.sync();
    }
    function queryChanged() {
      render(true); list.scrollTop = 0;
      if (SearchUtils.normalizeSearch(input.value)) ensureCatalog();
    }
    function open(text = "") {
      if (root.hidden) origin = document.activeElement;
      panel.closeMenu();
      root.hidden = false;
      input.value = text; selected = -1; page = 0;
      mount(); panel.bringToFront(); onVisibilityChange(true);
      input.focus({ preventScroll: true }); input.setSelectionRange(text.length, text.length);
      queryChanged();
    }
    function close({ focus = true } = {}) {
      if (root.hidden) return;
      panel.cancelDrag(); panel.closeMenu(); root.hidden = true;
      input.value = ""; matches = []; selected = -1; page = 0; list.replaceChildren();
      input.removeAttribute("aria-activedescendant");
      composing = false; mount(); onVisibilityChange(false);
      const target = origin; origin = null;
      if (focus) restoreFocus(target);
    }
    function confirm(index = selected) {
      if (commandMatches.length) {
        const command = commandMatches[index >= 0 ? index : 0];
        if (!command) return;
        close({ focus: false }); onCommand?.(command);
        return;
      }
      const stock = matches[index];
      if (!stock) return;
      close({ focus: false }); onConfirm(stock.key);
    }
    function turnPage(step) {
      page = Math.max(0, Math.min(Math.ceil(matches.length / pageSize) - 1, page + step));
      selected = Math.max(0, page * pageSize); render(); list.scrollTop = 0;
    }
    input.addEventListener("input", queryChanged);
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; mount(); queryChanged(); });
    root.querySelector("#global-search-close").addEventListener("click", () => close());
    previous.addEventListener("click", () => turnPage(-1)); next.addEventListener("click", () => turnPage(1));
    retry.addEventListener("click", retryCatalog);
    root.addEventListener("keydown", event => {
      if ((event.ctrlKey !== event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k"
        && keysEnabled() && !composing && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) close();
        return;
      }
      const editor = event.target.closest("input, select, textarea, [contenteditable]");
      const composingEntry = (event.isComposing || event.keyCode === 229 || event.key === "Process")
        && (/^Key[A-Z]$/.test(event.code) || ["Process", "Unidentified"].includes(event.key) && (!event.code || event.code === "Unidentified"));
      // Reuse the app's letter/IME and list-search entry guards from window controls.
      if (!editor && (/^[a-z]$/i.test(event.key) || composingEntry || event.key === "/" || event.code === "Slash" && !event.shiftKey)) return;
      // Controls in this window never navigate the underlying chart or quote table.
      event.stopPropagation();
      if (event.defaultPrevented || !keysEnabled() || composing || event.isComposing || event.keyCode === 229
        || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey && event.key !== "Tab") return;
      if (event.key === "Escape") { event.preventDefault(); close(); }
      else if (event.target === input && ["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        const total = commandMatches.length || matches.length;
        if (!total) return;
        selected = Math.max(0, Math.min(total - 1, selected + (event.key === "ArrowUp" ? -1 : 1)));
        if (!commandMatches.length) page = Math.floor(selected / pageSize);
        render();
        list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
      } else if (event.target === input && event.key === "Enter") {
        event.preventDefault(); if (!event.repeat) confirm();
      } else if (event.key === "Tab" && root.getAttribute("aria-modal") === "true") {
        const controls = [...root.querySelectorAll("button, input, select")].filter(node => !node.disabled && node.getClientRects().length);
        const boundary = event.shiftKey ? controls[0] : controls.at(-1), target = event.shiftKey ? controls.at(-1) : controls[0];
        if (event.target === boundary) { event.preventDefault(); target?.focus(); }
      }
    });
    document.addEventListener("fullscreenchange", () => {
      mount();
      if (!root.hidden) onVisibilityChange(true);
    });
    return { open, close, sync: render, get isOpen() { return !root.hidden; } };
  };
})();
