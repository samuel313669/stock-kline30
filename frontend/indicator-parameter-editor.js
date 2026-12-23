/* Parameter drafts belong to an editor context, indicator group and target timeframe. */
(() => {
  "use strict";
  window.createPriceSourceEditor = ({ root, getSettings, onApply, onStatus }) => {
    const p = window.KlineIndicatorParameters;
    const names = { ...window.KlineIndicators.overlayNames, ...window.KlineIndicators.subNames,
      recordHigh: "新高", recordLow: "新低", selectedPrice: "策略 · 所选价格", color: "普通配色 · 所选价格",
      supertrend: "Supertrend", chandelier: "ATR吊灯线", stall: "高低点停滞反转", pullback: "缩量回踩后放量", maPullback: "60日向上·5日回踩10日", squeeze: "布林收窄突破",
      indexTrend: "大盘与行业趋势", frameTrend: "高一级周期趋势" };
    let signature = "";
    function render() {
      const settings = getSettings(), config = p.normalizePriceSources(settings.priceSources), next = JSON.stringify(config);
      if (signature === next) return;
      signature = next;
      if (!root.children.length) {
        const options = inherit => Object.entries(p.priceNames).filter(([source]) => inherit || source !== "inherit")
          .map(([source, label]) => `<option value="${source}">${source === "original" && !inherit ? "沿用原定义" : label}</option>`).join("");
        const select = (kind, role) => `<label>${p.roleNames[role]}<select data-price-kind="${kind}" data-price-role="${role}" aria-label="${names[kind]} ${p.roleNames[role]}价格来源">${options(true)}</select><small data-price-effective="${kind}:${role}"></small></label>`;
        root.innerHTML = `<label class="price-global-label">全局价格来源<select data-price-default aria-label="全局价格来源">${options(false)}</select></label>
          <p class="section-note">所有周期共用。单项可覆盖全局；高、低价角色默认保留原定义。修改后立即生效，重置恢复原定义。</p>
          <details class="price-overrides"><summary>各指标价格来源与高级输入</summary><div class="price-source-groups">${Object.entries(p.priceRoles).map(([kind, roles]) =>
            `<fieldset class="price-source-group"><legend>${names[kind]}</legend>${select(kind, "price")}${roles.price2 ? select(kind, "price2") : ""}${roles.high ? `<details><summary>高级：高低价公式输入</summary>${select(kind, "high")}${select(kind, "low")}<p class="section-note">高价低于低价的样本留空；零区间沿用原公式，有限结果不裁剪。</p></details>` : ""}</fieldset>`).join("")}</div></details>
          <button class="text-button price-source-reset" type="button">重置全部价格来源</button>`;
      }
      root.querySelector("[data-price-default]").value = config.default;
      for (const input of root.querySelectorAll("[data-price-kind]")) {
        const kind = input.dataset.priceKind, role = input.dataset.priceRole;
        input.value = config.overrides[kind]?.[role] ?? (["high", "low"].includes(role) ? "original" : "inherit");
        root.querySelector(`[data-price-effective="${kind}:${role}"]`).textContent = "实际：" + p.priceNames[p.resolvePriceSource({ priceSources: config }, kind, role)];
      }
    }
    root.addEventListener("change", event => {
      if (!event.target.matches("[data-price-default], [data-price-kind]")) return;
      try {
        const settings = getSettings(), config = p.normalizePriceSources(settings.priceSources), input = event.target;
        if (input.matches("[data-price-default]")) config.default = input.value;
        else config.overrides[input.dataset.priceKind] = { ...config.overrides[input.dataset.priceKind], [input.dataset.priceRole]: input.value };
        onApply({ ...settings, priceSources: p.normalizePriceSources(config) }, "价格来源已保存，全部周期重新计算"); render();
      } catch (error) { onStatus(error.message); }
    });
    root.addEventListener("click", event => {
      if (event.target.closest(".price-source-reset")) { onApply({ ...getSettings(), priceSources: p.defaultPriceSources() }, "价格来源已恢复原定义"); render(); }
    });
    return { render };
  };
  window.createIndicatorParameterEditor = ({ root, getSettings, getPeriod, getGroups, getGroupPeriod, getContext = () => "", getLabel, onApply, onStatus }) => {
    const p = window.KlineIndicatorParameters, drafts = new Map();
    let target = "current", lastPeriod = getPeriod(), signature = "";
    const targetPeriod = () => target === "daily" ? "day" : getPeriod();
    const groups = () => getGroups ? getGroups() : [...new Set([...getSettings().overlays, getSettings().subIndicator].map(p.groupFor).filter(Boolean))];
    const editingPeriod = group => target === "daily" ? "day" : getGroupPeriod?.(group) || getPeriod();
    const draftKey = group => getContext() + ":" + editingPeriod(group) + ":" + group;
    const readDraft = group => Object.fromEntries([...root.querySelectorAll(`[data-parameter-group="${group}"]`)].map(input => [input.dataset.parameterField, input.value]));
    function forgetDrafts(period) {
      for (const key of drafts.keys()) if (key.startsWith(getContext() + ":") && (!period || key.startsWith(getContext() + ":" + period + ":"))) drafts.delete(key);
      signature = "";
    }
    function render() {
      const period = getPeriod();
      if (period !== lastPeriod) { target = "current"; lastPeriod = period; }
      const settings = getSettings(), selected = groups(), editing = targetPeriod(), daily = target === "daily" || (!getGroupPeriod && editing === "day");
      const hasBarPeriods = selected.some(group => p.definitions[group].barPeriods), onlyBarPeriods = selected.length && selected.every(group => p.definitions[group].barPeriods);
      if (!selected.length) {
        root.innerHTML = '<p class="section-note parameter-empty">当前编辑区没有带周期参数的指标。</p>'; signature = ""; return;
      }
      const values = Object.fromEntries(selected.map(group => [group, p.resolveParameters(settings, editingPeriod(group))[group]]));
      const hasOverrides = selected.some(group => settings.periodOverrides[editingPeriod(group)]?.[group]);
      const next = JSON.stringify([getContext(), period, target, selected, values, settings.periodOverrides]);
      if (signature === next) return;
      signature = next;
      root.innerHTML = `<div class="parameter-targets" role="group" aria-label="参数编辑范围">
        <button type="button" class="btn" data-parameter-target="current" aria-pressed="${target === "current"}">当前周期 · ${p.periodNames[period]}</button>
        <button type="button" class="btn" data-parameter-target="daily" aria-pressed="${target === "daily"}" ${period === "day" && !selected.some(group => (getGroupPeriod?.(group) || period) !== "day") ? "hidden" : ""}>${onlyBarPeriods ? "通道默认根数" : "日线基准"}</button></div>
        <p class="section-note indicator-timeframe-note">${daily ? onlyBarPeriods ? "通道默认根数，所有周期直接使用，不按日线时长换算。应用后保留各周期自定义覆盖。" : "日线基准，单位为根。应用后清除按时长换算指标的周期覆盖，并重新换算。" : getGroupPeriod ? "各组使用下方标注的实际周期，周期单位为根。应用后保留其他周期的自定义参数。" : p.periodNames[period] + "参数，单位为根。自定义值仅用于当前周期；其他周期继续使用各自的设置。"}${hasBarPeriods && !onlyBarPeriods ? " 恐贪通道直接按当前K线根数计算，不换算时长，各周期覆盖独立保留。" : ""}</p>
        <div class="parameter-groups">${selected.map(group => {
          const definition = p.definitions[group], groupEditing = editingPeriod(group), custom = !!settings.periodOverrides[groupEditing]?.[group];
          return `<fieldset class="parameter-group" data-parameter-section="${group}"><legend>${definition.label}</legend>
            ${definition.note ? `<p class="section-note parameter-rule-note">${definition.note}</p>` : ""}
            ${group === p.groupFor(settings.subIndicator) ? '<button type="button" class="text-button parameter-preset" data-parameter-preset="' + group + '">填入常用组合</button>' : ""}
            <p class="section-note parameter-source">${daily ? definition.barPeriods ? "默认根数（各周期共用）" : "日线基准" : (getLabel?.() || (definition.reference ? "参考" : "主图")) + p.periodNames[groupEditing] + " · " + (custom ? "自定义" : definition.barPeriods ? "默认根数（不换算）" : "自动按日线基准换算")}</p>
            <div class="indicator-parameters">${Object.entries(definition.fields).map(([key, info]) => `<label class="${Array.isArray(info.value) ? "parameter-array" : ""}">${info.label}
              <input class="${info.className || ""}" data-parameter-group="${group}" data-parameter-field="${key}"
                type="${Array.isArray(info.value) ? "text" : "number"}" ${Array.isArray(info.value) ? 'inputmode="text"' : `min="${info.minimum}" max="${info.type === "number" ? info.maximum : groupEditing === "day" ? 250 : 12000}" step="${info.step || 1}"`}
                aria-label="${definition.label} ${info.label}" autocomplete="off"></label>`).join("")}</div></fieldset>`;
        }).join("")}</div>
        <p class="section-note parameter-empty" ${selected.length ? "hidden" : ""}>选择带周期参数的主图或副图指标后，可在此编辑。筹码线在“筹码与成本”中配置。</p>
        <p class="section-note parameter-limits" ${selected.length ? "" : "hidden"}>${daily ? "日线周期范围1—250" : "当前周期范围1—12000"}；周期单位为根，倍数与比例不随周期换算。回归至少2根。样本不足时留空，重复的独立线合并显示。</p>
        <div class="parameter-actions"><button class="btn indicator-apply" type="button" ${selected.length ? "" : "hidden"}>${daily ? onlyBarPeriods ? "应用通道默认根数" : "应用日线基准并重算全部周期" : "应用当前周期参数"}</button>
          <button class="text-button parameter-reset" type="button" ${daily ? "hidden" : ""} ${hasOverrides ? "" : "disabled"}>${onlyBarPeriods ? "恢复默认根数" : "恢复日线换算"}</button></div>`;
      for (const group of selected) {
        const draft = drafts.get(draftKey(group));
        for (const input of root.querySelectorAll(`[data-parameter-group="${group}"]`)) {
          const key = input.dataset.parameterField, value = values[group][key];
          input.value = draft?.[key] ?? (Array.isArray(value) ? value.join(",") : String(value));
        }
      }
    }
    function apply() {
      const editing = targetPeriod(), selected = groups();
      if (!selected.length) return;
      try {
        const values = Object.fromEntries(selected.map(group => {
          const raw = readDraft(group);
          return [group, Object.fromEntries(Object.entries(p.definitions[group].fields).map(([key, info]) => [key,
            Array.isArray(info.value) ? raw[key].trim().split(/[,，、/\s]+/).filter(Boolean).map(Number) : (raw[key].trim() === "" ? NaN : Number(raw[key]))]))];
        }));
        let next;
        if (!getGroupPeriod || target === "daily") next = p.applyParameters(getSettings(), editing, values);
        else {
          // Validate every group before applying any patch to the saved configuration.
          const patches = selected.map(group => [group, editingPeriod(group), p.normalizeGroup(group, values[group], editingPeriod(group) === "day" ? 250 : 12000)]);
          next = { ...getSettings(), dailyParameters: { ...getSettings().dailyParameters }, periodOverrides: JSON.parse(JSON.stringify(getSettings().periodOverrides)) };
          for (const [group, frame, value] of patches) {
            if (frame === "day") next.dailyParameters[group] = value;
            else next.periodOverrides[frame] = { ...next.periodOverrides[frame], [group]: value };
          }
        }
        if (onApply(next, target === "daily" || (!getGroupPeriod && editing === "day")
          ? selected.some(group => p.definitions[group].barPeriods) ? "参数已保存，恐贪通道按根数计算，各周期自定义覆盖保留" : "日线基准已保存，全部周期已重新换算" : "各组实际周期参数已保存")) {
          if (target === "daily" || (!getGroupPeriod && editing === "day")) forgetDrafts();
          else { for (const group of selected) drafts.delete(draftKey(group)); signature = ""; }
          render(); root.querySelector(".indicator-apply").focus({ preventScroll: true });
        }
      } catch (error) { onStatus(error.message); }
    }
    root.addEventListener("input", event => {
      const group = event.target.dataset.parameterGroup;
      if (group) drafts.set(draftKey(group), readDraft(group));
    });
    root.addEventListener("keydown", event => {
      if (event.key === "Enter" && event.target.matches("input") && !event.isComposing && !event.ctrlKey && !event.metaKey) { event.preventDefault(); apply(); }
    });
    root.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.parameterTarget) {
        target = button.dataset.parameterTarget; render(); root.querySelector(`[data-parameter-target="${target}"]`).focus();
      } else if (button.dataset.parameterPreset) {
        const group = button.dataset.parameterPreset, period = editingPeriod(group);
        const preset = p.resolveParameters({ dailyParameters: p.defaults(), periodOverrides: {} }, period)[group];
        drafts.set(draftKey(group), Object.fromEntries(Object.entries(preset).map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : String(value)])));
        signature = ""; render(); root.querySelector(`[data-parameter-group="${group}"]`).focus({ preventScroll: true });
        onStatus("常用组合已填入，应用后生效。");
      } else if (button.matches(".indicator-apply")) apply();
      else if (button.matches(".parameter-reset")) {
        const period = getPeriod();
        const selected = groups(), resetConverted = selected.some(group => !p.definitions[group].barPeriods);
        const resetGroups = Object.keys(getSettings().periodOverrides[period] || {}).filter(group => selected.includes(group) || resetConverted && !p.definitions[group].barPeriods);
        const next = getGroupPeriod ? { ...getSettings(), periodOverrides: JSON.parse(JSON.stringify(getSettings().periodOverrides)) } : p.clearOverrides(getSettings(), period, resetGroups);
        if (getGroupPeriod) for (const group of groups()) {
          const frame = editingPeriod(group); if (next.periodOverrides[frame]) delete next.periodOverrides[frame][group];
        }
        if (onApply(next, groups().every(group => p.definitions[group].barPeriods) ? "已恢复默认根数" : "已恢复日线换算")) {
          if (getGroupPeriod) forgetDrafts(); else forgetDrafts(period);
          render(); root.querySelector('[data-parameter-target="current"]').focus({ preventScroll: true });
        }
      }
    });
    return { render, suspend() { root.replaceChildren(); signature = ""; }, discardDrafts() { drafts.clear(); signature = ""; render(); }, editCurrent() { target = "current"; render(); } };
  };
})();
