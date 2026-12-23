/* Cross-workspace research basket persisted cleanly in localStorage. */
"use strict";
window.createResearchBasket = ({ button, countEl, popover, getInstrument, onOpenStock, onSendComparison, onAddFavorites, onChange, escapeHTML }) => {
  const storageKey = "kline30.research-basket.v1";
  const maxKeys = 200;
  const esc = escapeHTML || (v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]));
  const validKey = key => typeof key === "string" && (/^\d{6}$/.test(key) || /^index-(sh|sz|bj)-\d{6}$/.test(key)
    || /^index-industry-(equal|median)-[XT]\d+$/.test(key)
    || /^index-custom-equal-bank-(resonance|opposite|remainder)$/.test(key));
  const items = [];
  const itemSet = new Set();

  function load() {
    items.length = 0;
    itemSet.clear();
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved?.version === 1 && Array.isArray(saved.keys)) {
        for (const key of saved.keys) {
          if (validKey(key) && !itemSet.has(key) && items.length < maxKeys) {
            items.push(key);
            itemSet.add(key);
          }
        }
      }
    } catch { /* Safe fallback when storage is disabled or corrupted. */ }
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, keys: items }));
    } catch { /* Ignore storage quota errors cleanly. */ }
  }

  function has(key) {
    return itemSet.has(key);
  }

  function notify() {
    save();
    render();
    onChange?.(items.slice());
  }

  function add(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    let changed = false;
    for (const key of list) {
      if (validKey(key) && !itemSet.has(key) && items.length < maxKeys) {
        items.push(key);
        itemSet.add(key);
        changed = true;
      }
    }
    if (changed) notify();
    return changed;
  }

  function remove(key) {
    if (!itemSet.has(key)) return false;
    itemSet.delete(key);
    const idx = items.indexOf(key);
    if (idx >= 0) items.splice(idx, 1);
    notify();
    return true;
  }

  function toggle(key) {
    if (has(key)) return remove(key), false;
    return add(key);
  }

  function clear() {
    if (!items.length) return false;
    items.length = 0;
    itemSet.clear();
    notify();
    return true;
  }

  function keys() {
    return items.slice();
  }

  function isOpen() {
    return Boolean(popover && !popover.hidden);
  }

  function close({ focusButton = false } = {}) {
    if (!popover || popover.hidden) return;
    popover.hidden = true;
    button?.setAttribute("aria-expanded", "false");
    if (focusButton) button?.focus({ preventScroll: true });
  }

  function open() {
    if (!popover) return;
    render();
    popover.hidden = false;
    button?.setAttribute("aria-expanded", "true");
  }

  function render() {
    if (countEl) countEl.textContent = String(items.length);
    if (button) {
      button.classList.toggle("has-items", items.length > 0);
      button.setAttribute("aria-label", `标的篮子，共 ${items.length} 项`);
    }
    if (!popover) return;
    const stockKeys = items.filter(k => /^\d{6}$/.test(k));
    const rowsHtml = items.length ? items.map(key => {
      const inst = getInstrument?.(key);
      const name = inst?.name || key;
      const code = inst?.code || key;
      const isIndex = key.startsWith("index-");
      return `<div class="basket-row" data-basket-item="${esc(key)}">
        <button type="button" class="basket-item-open" data-basket-open="${esc(key)}" title="在个股精研打开">
          <strong>${esc(name)}</strong>
          <small>${esc(code)}${isIndex ? " · 指数" : ""}</small>
        </button>
        <button type="button" class="basket-item-remove" data-basket-remove="${esc(key)}" aria-label="从篮子移出 ${esc(name)}">×</button>
      </div>`;
    }).join("") : '<p class="section-note basket-empty">暂无暂存标的。可在市场雷达、选股扫描或个股精研中添加标的，并跨视图送入同图对比或自选组。</p>';

    popover.innerHTML = `<div class="basket-popover-head">
      <div><h3>跨视图标的篮子</h3><p class="section-note">已暂存 <b class="mono">${items.length}</b> 项（含 ${stockKeys.length} 只股票）</p></div>
      <button type="button" class="btn" data-basket-close>关闭</button>
    </div>
    <div class="basket-popover-list">${rowsHtml}</div>
    <div class="basket-popover-actions">
      <button type="button" class="btn primary" data-basket-send-comparison ${items.length ? "" : "disabled"}>送入同图对比 ›</button>
      <button type="button" class="btn" data-basket-add-favorites ${items.length ? "" : "disabled"}>加入自选组</button>
      <button type="button" class="text-button" data-basket-clear ${items.length ? "" : "disabled"}>清空</button>
    </div>`;
  }

  button?.addEventListener("click", event => {
    event.stopPropagation();
    if (isOpen()) close();
    else open();
  });

  popover?.addEventListener("click", event => {
    event.stopPropagation();
    const closeBtn = event.target.closest("[data-basket-close]");
    if (closeBtn) { close({ focusButton: true }); return; }
    const openBtn = event.target.closest("[data-basket-open]");
    if (openBtn) {
      const key = openBtn.dataset.basketOpen;
      close();
      onOpenStock?.(key);
      return;
    }
    const rmBtn = event.target.closest("[data-basket-remove]");
    if (rmBtn) {
      const removedKey = rmBtn.dataset.basketRemove;
      const idx = items.indexOf(removedKey);
      remove(removedKey);
      const remaining = [...popover.querySelectorAll("[data-basket-remove]")];
      const nextFocus = remaining[Math.min(idx, remaining.length - 1)] || popover.querySelector("[data-basket-close]");
      nextFocus?.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest("[data-basket-send-comparison]")) {
      const selected = keys();
      close();
      onSendComparison?.(selected);
      return;
    }
    if (event.target.closest("[data-basket-add-favorites]")) {
      onAddFavorites?.(keys());
      render();
      return;
    }
    if (event.target.closest("[data-basket-clear]")) clear();
  });

  document.addEventListener("click", event => {
    if (!isOpen()) return;
    if (popover.contains(event.target) || button?.contains(event.target)) return;
    close();
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && isOpen() && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      event.stopPropagation();
      close({ focusButton: true });
    }
  });

  load();
  render();
  return { has, add, remove, toggle, clear, keys, render, open, close, isOpen };
};
