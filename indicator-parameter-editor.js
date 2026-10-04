/* Parameter drafts belong to one indicator group and one target timeframe. */
(() => {
  "use strict";
  window.createIndicatorParameterEditor = ({ root, getSettings, getPeriod, getGroups, onApply, onStatus }) => {
    const p = window.KlineIndicatorParameters, drafts = new Map();
    let target = "current", lastPeriod = getPeriod(), signature = "";
    const targetPeriod = () => target === "daily" ? "day" : getPeriod();
    const groups = () => getGroups ? getGroups() : [...new Set([...getSettings().overlays, getSettings().subIndicator].map(p.groupFor).filter(Boolean))];
    const draftKey = group => targetPeriod() + ":" + group;
    const readDraft = group => Object.fromEntries([...root.querySelectorAll(`[data-parameter-group="${group}"]`)].map(input => [input.dataset.parameterField, input.value]));
    function forgetDrafts(period) {
      for (const key of drafts.keys()) if (!period || key.startsWith(period + ":")) drafts.delete(key);
      signature = "";
    }
    function render() {
      const period = getPeriod();
      if (period !== lastPeriod) { target = "current"; lastPeriod = period; }
      const settings = getSettings(), selected = groups(), editing = targetPeriod(), daily = editing === "day";
      const values = daily ? settings.dailyParameters : p.resolveParameters(settings, editing);
      const next = JSON.stringify([period, target, selected, values, settings.periodOverrides[editing]]);
      if (signature === next) return;
      signature = next;
      root.innerHTML = `<div class="parameter-targets" role="group" aria-label="参数编辑范围">
        <button type="button" class="btn" data-parameter-target="current" aria-pressed="${target === "current"}">当前周期 · ${p.periodNames[period]}</button>
        <button type="button" class="btn" data-parameter-target="daily" aria-pressed="${target === "daily"}" ${period === "day" ? "hidden" : ""}>日线基准</button></div>
        <p class="section-note indicator-timeframe-note">${daily ? "日线基准，单位为根。应用后清除所有周期的自定义参数，并重新换算全部主副图指标。" : p.periodNames[period] + "参数，单位为根。自定义值仅用于当前周期；其他周期继续使用各自的设置。"}</p>
        <div class="parameter-groups">${selected.map(group => {
          const definition = p.definitions[group], custom = !!settings.periodOverrides[editing]?.[group];
          return `<fieldset class="parameter-group" data-parameter-section="${group}"><legend>${definition.label}</legend>
            ${group === p.groupFor(settings.subIndicator) ? '<button type="button" class="text-button parameter-preset" data-parameter-preset="' + group + '">填入常用组合</button>' : ""}
            <p class="section-note parameter-source">${daily ? "日线基准" : custom ? "当前周期 · 自定义" : "自动按日线换算"}</p>
            <div class="indicator-parameters">${Object.entries(definition.fields).map(([key, info]) => `<label class="${Array.isArray(info.value) ? "parameter-array" : ""}">${info.label}
              <input class="${info.className || ""}" data-parameter-group="${group}" data-parameter-field="${key}"
                type="${Array.isArray(info.value) ? "text" : "number"}" ${Array.isArray(info.value) ? 'inputmode="text"' : `min="${info.minimum}" max="${daily ? 250 : 12000}" step="1"`}
                aria-label="${definition.label} ${info.label}" autocomplete="off"></label>`).join("")}</div></fieldset>`;
        }).join("")}</div>
        <p class="section-note parameter-empty" ${selected.length ? "hidden" : ""}>选择带周期参数的主图或副图指标后，可在此编辑。筹码线在“筹码与成本”中配置。</p>
        <p class="section-note parameter-limits" ${selected.length ? "" : "hidden"}>${daily ? "日线周期范围1—250" : "当前周期范围1—12000"}；回归至少2根。样本不足时留空，重复的独立线合并显示。</p>
        <div class="parameter-actions"><button class="btn indicator-apply" type="button" ${selected.length ? "" : "hidden"}>${daily ? "应用日线基准并重算全部周期" : "应用当前周期参数"}</button>
          <button class="text-button parameter-reset" type="button" ${daily ? "hidden" : ""} ${Object.keys(settings.periodOverrides[editing] || {}).length ? "" : "disabled"}>恢复日线换算</button></div>`;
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
            Array.isArray(info.value) ? raw[key].trim().split(/[,，、/\s]+/).filter(Boolean).map(Number) : Number(raw[key])]))];
        }));
        const next = p.applyParameters(getSettings(), editing, values);
        if (onApply(next, editing === "day" ? "日线基准已保存，全部周期已重新换算" : p.periodNames[editing] + "自定义参数已保存")) {
          if (editing === "day") forgetDrafts();
          else { for (const group of selected) drafts.delete(editing + ":" + group); signature = ""; }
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
        const group = button.dataset.parameterPreset, period = targetPeriod();
        const preset = p.resolveParameters({ dailyParameters: p.defaults(), periodOverrides: {} }, period)[group];
        drafts.set(draftKey(group), Object.fromEntries(Object.entries(preset).map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : String(value)])));
        signature = ""; render(); root.querySelector(`[data-parameter-group="${group}"]`).focus({ preventScroll: true });
        onStatus("常用组合已填入，应用后生效。");
      } else if (button.matches(".indicator-apply")) apply();
      else if (button.matches(".parameter-reset")) {
        const period = getPeriod();
        if (onApply(p.clearOverrides(getSettings(), period), p.periodNames[period] + "已恢复日线换算")) {
          forgetDrafts(period); render(); root.querySelector('[data-parameter-target="current"]').focus({ preventScroll: true });
        }
      }
    });
    return { render, discardDrafts() { forgetDrafts(); render(); }, editCurrent() { target = "current"; render(); } };
  };
})();
