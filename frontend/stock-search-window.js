(() => {
  "use strict";
  let frontLayer = 7;

  window.createStockSearchWindow = ({ root, prefix = "stock-window", storageKey = "kline30.search-window.v1",
    name = "股票列表", floatingOnly = false, initialAnchor = "left", listSelector = "#stock-list",
    close = () => root.querySelector('[data-close-sidebar="left"]').click() }) => {
    const control = suffix => root.querySelector("#" + prefix + "-" + suffix);
    const heading = root.querySelector(".stock-window-heading");
    const grip = control("drag"), mode = control("mode"), position = control("position");
    const positionLabel = control("position-label");
    const lock = control("lock"), reset = control("reset");
    const more = control("more"), menu = control("menu");
    const settings = root.querySelector(".stock-window-settings"), settingsHome = control("settings-home");
    const actions = root.querySelector(".stock-window-actions"), filters = root.querySelector(".stock-window-filters");
    const list = root.querySelector(listSelector);
    const filterHomes = [...root.querySelectorAll(":scope > #stock-search-status, :scope > #retry-search-indices, :scope > .stock-navigation-tabs, :scope > .stock-navigation-panel, :scope > .market-tabs, :scope > .list-filter-summary, :scope > #favorite-status, :scope > #comparison-sort, :scope > #comparison-added")].map(node => {
      const home = document.createComment("stock-window-filter-home"); node.before(home);
      return { node, home };
    });
    let state = { version: 1, mode: floatingOnly ? "floating" : "fixed", anchor: initialAnchor, locked: false, point: null };
    let drag = null, layoutMode = null, temporaryState = null;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      const validPoint = saved?.point && [saved.point.x, saved.point.y].every(value => Number.isFinite(value) && value >= 0);
      if (saved?.version === 1 && ["fixed", "floating"].includes(saved.mode)
          && ["left", "center", "right", "custom"].includes(saved.anchor) && typeof saved.locked === "boolean"
          && (saved.anchor !== "custom" || validPoint)) {
        state = { version: 1, mode: floatingOnly ? "floating" : saved.mode, anchor: saved.anchor, locked: saved.locked,
          point: validPoint ? { x: saved.point.x, y: saved.point.y } : null };
      }
    } catch { /* Keep window settings usable without browser storage. */ }

    function persist() {
      if (temporaryState) return;
      try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* Keep the position for this page. */ }
    }
    function bounds() {
      const width = Math.max(1, window.innerWidth), height = Math.max(1, window.innerHeight);
      const margin = Math.min(12, width / 4, height / 4), rect = root.getBoundingClientRect();
      const panelWidth = Math.min(rect.width || 400, width - margin * 2);
      const panelHeight = Math.min(rect.height || 680, height - margin * 2);
      return { margin, maxX: Math.max(margin, width - panelWidth - margin), maxY: Math.max(margin, height - panelHeight - margin) };
    }
    function clamp(point) {
      const { margin, maxX, maxY } = bounds();
      return { x: Math.round(Math.max(margin, Math.min(point.x, maxX))), y: Math.round(Math.max(margin, Math.min(point.y, maxY))) };
    }
    function currentPoint() {
      const { margin, maxX, maxY } = bounds();
      return clamp(state.anchor === "custom" && state.point ? state.point : state.anchor === "right" ? { x: maxX, y: margin }
        : state.anchor === "center" ? { x: (margin + maxX) / 2, y: (margin + maxY) / 2 } : { x: margin, y: margin });
    }
    function place(point) {
      root.style.left = point.x + "px"; root.style.top = point.y + "px";
    }
    function closeMenu(restoreFocus = false) {
      const wasOpen = !menu.hidden;
      menu.hidden = true; more.setAttribute("aria-expanded", "false");
      if (wasOpen && restoreFocus && !more.hidden && !root.hidden) more.focus({ preventScroll: true });
    }
    function syncColumns() {
      // Classic Windows scrollbars consume list width; keep the header on the same columns.
      root.style.setProperty("--stock-window-scrollbar", Math.max(0, list.offsetWidth - list.clientWidth) + "px");
    }
    function sync() {
      const floating = state.mode === "floating";
      let restoreFocus = null;
      if (layoutMode !== state.mode) {
        const focus = document.activeElement, movingFocus = settings.contains(focus) || focus === lock;
        closeMenu();
        if (floating) {
          menu.append(settings); actions.prepend(lock);
          for (const { node } of filterHomes) filters?.append(node);
        } else {
          settingsHome.append(settings); reset.before(lock);
          for (const { node, home } of filterHomes) home.after(node);
        }
        layoutMode = state.mode;
        // A mode change can move the focused select into a closed settings panel.
        if (movingFocus && !root.hidden) restoreFocus = floating ? more : mode;
      }
      if (!floating || root.hidden) closeMenu();
      root.classList.toggle("stock-window-floating", floating);
      root.classList.toggle("stock-window-locked", floating && state.locked);
      root.dataset.windowMode = state.mode;
      mode.value = state.mode; mode.disabled = Boolean(temporaryState); position.value = state.anchor;
      positionLabel.hidden = lock.hidden = reset.hidden = grip.hidden = !floating;
      more.hidden = !floating;
      if (filters) filters.hidden = !floating;
      restoreFocus?.focus({ preventScroll: true });
      grip.disabled = state.locked;
      lock.setAttribute("aria-pressed", String(state.locked));
      lock.setAttribute("aria-label", (state.locked ? "解锁" : "锁定") + name + "浮窗位置");
      lock.title = state.locked ? "位置已锁定，点击解锁" : "锁定搜索浮窗位置";
      lock.querySelector(".stock-window-fixed-label").textContent = state.locked ? "解锁" : "锁定";
      heading.title = floating ? state.locked ? "位置已锁定，点击解锁后可拖动" : "拖动标题栏移动" + name : "固定侧栏；切换为浮动窗口后可拖动";
      if (floating) place(currentPoint());
      else { root.style.removeProperty("left"); root.style.removeProperty("top"); root.style.removeProperty("z-index"); }
      syncColumns();
    }
    function moveTo(point) {
      state.anchor = "custom"; state.point = clamp(point); position.value = "custom";
      place(state.point);
    }
    function finishDrag(cancel = false) {
      if (!drag) return;
      const previous = drag; drag = null;
      root.classList.remove("stock-window-dragging");
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onDragKeyDown, true);
      if (cancel) { state = previous.state; sync(); }
      else if (previous.moved) persist();
      if (heading.hasPointerCapture?.(previous.id)) heading.releasePointerCapture(previous.id);
    }
    function onPointerMove(event) {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      moveTo({ x: drag.point.x + dx, y: drag.point.y + dy });
    }
    function onPointerUp(event) { if (event.pointerId === drag?.id) finishDrag(); }
    function onPointerCancel(event) { if (event.pointerId === drag?.id) finishDrag(true); }
    function onDragKeyDown(event) {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); finishDrag(true);
    }
    heading.addEventListener("pointerdown", event => {
      if (state.mode !== "floating" || state.locked || event.button !== 0 || event.isPrimary === false || drag) return;
      const control = event.target.closest("button, input, select, textarea, a");
      if (control && control !== grip) return;
      closeMenu();
      event.preventDefault();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, point: currentPoint(), state: { ...state }, moved: false };
      root.classList.add("stock-window-dragging");
      try { heading.setPointerCapture?.(event.pointerId); } catch { /* Window listeners also track uncaptured pointers. */ }
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("keydown", onDragKeyDown, true);
    });
    heading.addEventListener("lostpointercapture", () => finishDrag(true));
    more.addEventListener("click", () => {
      if (state.mode !== "floating") return;
      if (!menu.hidden) { closeMenu(true); return; }
      finishDrag(true); menu.hidden = false; more.setAttribute("aria-expanded", "true");
    });
    document.addEventListener("pointerdown", event => {
      if (!menu.hidden && !menu.contains(event.target) && !more.contains(event.target)) closeMenu();
    }, true);
    window.addEventListener("keydown", event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== "Escape") return;
      if (!menu.hidden) {
        event.preventDefault(); event.stopPropagation(); closeMenu(true);
      } else if (state.mode === "floating" && !root.hidden && more.contains(event.target)) {
        event.preventDefault(); event.stopPropagation(); close();
      }
    }, true);
    grip.addEventListener("keydown", event => {
      if (state.mode !== "floating" || state.locked || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (!steps[event.key] && event.key !== "Home") return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Home") { state.anchor = initialAnchor; state.point = null; sync(); }
      else {
        const point = currentPoint(), step = event.shiftKey ? 50 : 10, [dx, dy] = steps[event.key];
        moveTo({ x: point.x + dx * step, y: point.y + dy * step });
      }
      persist();
    });
    mode.addEventListener("change", () => {
      const value = mode.value;
      if (!["fixed", "floating"].includes(value) || floatingOnly || temporaryState) return;
      finishDrag(true); state.mode = value; sync(); persist();
    });
    position.addEventListener("change", () => {
      const value = position.value;
      if (!["left", "center", "right"].includes(value)) return;
      finishDrag(true); state.anchor = value; state.point = null; sync(); persist();
    });
    lock.addEventListener("click", () => { finishDrag(true); state.locked = !state.locked; sync(); persist(); });
    reset.addEventListener("click", () => { finishDrag(true); state.anchor = initialAnchor; state.point = null; sync(); persist(); });
    function bringToFront() { root.style.zIndex = String(++frontLayer); }
    function setTemporaryFloating(enabled) {
      if (enabled === Boolean(temporaryState)) return;
      finishDrag(true); closeMenu();
      if (enabled) {
        temporaryState = state;
        state = { ...state, mode: "floating", point: state.point ? { ...state.point } : null };
      } else {
        state = temporaryState; temporaryState = null;
      }
      sync();
    }
    root.addEventListener("pointerdown", bringToFront, true);
    window.addEventListener("resize", () => { finishDrag(true); sync(); });
    window.addEventListener("blur", () => finishDrag(true));
    if (window.ResizeObserver) new ResizeObserver(syncColumns).observe(list);
    sync();
    return { sync, bringToFront, closeMenu, setTemporaryFloating, cancelDrag: () => finishDrag(true) };
  };
})();
