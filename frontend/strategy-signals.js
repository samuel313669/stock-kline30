/* Strategy signal timeline & T-10 / T+1..T+10 return statistics workbench panel. */
(() => {
  "use strict";

  function createStrategySignals({
    root,
    request,
    getScope = () => ({ stocks: [], codes: [], label: "全市场" }),
    getAdjustment = () => "qfq",
    openStock = () => {},
    onSendComparison = () => {},
    onAddBasket = () => {},
    escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  }) {
    const esc = escapeHTML;
    const horizons = Array.from({ length: 10 }, (_, i) => String(i + 1));
    const fmtPct = value => Number.isFinite(value) ? (value > 0 ? "+" : "") + value.toFixed(2) + "%" : "—";
    const fmtRate = value => Number.isFinite(value) ? value.toFixed(1) + "%" : "—";
    const fmtNum = value => Number.isFinite(value) ? value.toLocaleString("zh-CN") : "—";
    const fmtPrice = value => Number.isFinite(value) ? value.toFixed(2) : "—";
    const signClass = value => Number.isFinite(value) ? (value > 0 ? "up" : value < 0 ? "down" : "flat") : "flat";

    let generation = 0;
    let running = false;
    let jobId = null;
    let result = null;
    let selectedDate = null;
    let eventsScopeDate = null;
    let statsMode = "overall";
    let hoverDate = null;
    let eventsData = null;
    let eventsOffset = 0;
    const pageLimit = 100;
    let searchText = "";
    let pollTimer = null;
    let jobController = null;
    let eventsController = null;

    const initialAdjust = ["qfq", "hfq", "none"].includes(getAdjustment?.()) ? getAdjustment() : "qfq";

    root.innerHTML = `<div class="section-heading">
        <div>
          <h3>策略信号时间线与近10日 / T+1～T+10 涨跌统计</h3>
          <p class="section-note">统计全市场或当前列表每日触发次数时间线，并追踪信号前10日与后 T+1～T+10 交易日涨跌表现（仅本地已收盘日线与缓存因子）。</p>
        </div>
        <div class="trading-result-actions">
          <button type="button" class="btn" data-sig-export="timeline" disabled>导出时间线CSV</button>
          <button type="button" class="btn" data-sig-export="events" disabled>导出明细CSV</button>
        </div>
      </div>
      <form class="sig-form" data-sig-form novalidate>
        <div class="sig-form-grid">
          <label>扫描策略
            <select data-sig-strategy aria-label="扫描策略">
              <option value="ma60_up_ma5_pullback_ma10">MA60向上 · 5日均线回踩10日线</option>
            </select>
          </label>
          <label>股票范围
            <select data-sig-scope aria-label="信号扫描股票范围">
              <option value="all">全市场</option>
              <option value="list">当前列表范围</option>
            </select>
          </label>
          <label>复权口径
            <select data-sig-adjust aria-label="信号扫描复权口径">
              <option value="qfq" ${initialAdjust === "qfq" ? "selected" : ""}>前复权</option>
              <option value="hfq" ${initialAdjust === "hfq" ? "selected" : ""}>后复权</option>
              <option value="none" ${initialAdjust === "none" ? "selected" : ""}>不复权</option>
            </select>
          </label>
          <label>时间窗口
            <select data-sig-range-mode aria-label="信号扫描时间窗口">
              <option value="60">近 60 个交易日</option>
              <option value="120" selected>近 120 个交易日</option>
              <option value="240">近 240 个交易日</option>
              <option value="custom">自定义日期</option>
            </select>
          </label>
          <label>开始日期
            <input type="date" data-sig-start aria-label="时间线开始日期" disabled>
          </label>
          <label>结束日期
            <input type="date" data-sig-end aria-label="时间线结束日期" disabled>
          </label>
          <label>快线周期 (MA5)
            <input type="number" data-sig-fast min="1" max="60" step="1" value="5" aria-label="快线周期">
          </label>
          <label>回踩线周期 (MA10)
            <input type="number" data-sig-mid min="2" max="120" step="1" value="10" aria-label="回踩线周期">
          </label>
          <label>趋势线周期 (MA60)
            <input type="number" data-sig-trend min="3" max="250" step="1" value="60" aria-label="趋势线周期">
          </label>
          <label>趋势向上跨度 / 日
            <input type="number" data-sig-slope-days min="1" max="60" step="1" value="1" aria-label="趋势向上跨度">
          </label>
          <label>贴近上沿容差 / %
            <input type="number" data-sig-near-pct min="0" max="20" step="0.1" value="1" aria-label="贴近上沿容差百分比">
          </label>
          <label>允许跌破下沿 / %
            <input type="number" data-sig-below-pct min="0" max="20" step="0.1" value="0" aria-label="允许跌破下沿百分比">
          </label>
        </div>
        <div class="sig-form-footer">
          <div class="sig-checkboxes">
            <label><input type="checkbox" data-sig-exclude-st checked> 排除 ST / 退市</label>
            <label><input type="checkbox" data-sig-exclude-bj checked> 排除北交所</label>
            <label><input type="checkbox" data-sig-dedupe> 连续日去重（仅记首日）</label>
          </div>
          <div class="sig-form-actions">
            <button type="submit" class="btn primary" data-sig-run>开始扫描统计</button>
            <button type="button" class="btn" data-sig-cancel disabled>取消</button>
          </div>
        </div>
        <p class="sig-error" data-sig-error role="alert" hidden></p>
      </form>
      <div class="stats-progress sig-progress" data-sig-progress hidden>
        <progress max="1" value="0" aria-label="策略信号扫描进度"></progress>
        <p data-sig-progress-text></p>
      </div>
      <p class="section-note sig-status" data-sig-status role="status" aria-live="polite">设置条件后点击“开始扫描统计”，统计时间线与近10日、T+1～T+10 涨跌分布。</p>
      <div class="sig-results" data-sig-results hidden>
        <div class="sig-kpi-grid" data-sig-kpis aria-label="信号统计核心指标"></div>
        <section class="sig-block" aria-label="每日触发次数时间线">
          <div class="section-heading">
            <div>
              <h4>每日触发次数时间线</h4>
              <p class="section-note" data-sig-readout aria-live="polite">点击柱条查看当日触发个股与涨跌明细；左右键可逐日切换。</p>
            </div>
          </div>
          <div class="sig-chart-wrap">
            <svg class="sig-chart-svg" data-sig-chart viewBox="0 0 900 220" role="img" tabindex="0" aria-label="策略每日触发次数时间线图"></svg>
          </div>
        </section>
        <section class="sig-block" aria-label="近10日与未来T+1至T+10涨跌统计">
          <div class="section-heading">
            <div>
              <h4>近10日及未来 T+1～T+10 涨跌分布</h4>
              <p class="section-note" data-sig-horizon-note>共同交易日历统计；未到期与停牌/缺因子不补值、不顺延端点。</p>
            </div>
            <div class="sig-mode-switch" role="group" aria-label="汇总口径切换">
              <button type="button" class="btn" data-sig-stats-mode="overall" aria-pressed="true">全时间线汇总</button>
              <button type="button" class="btn" data-sig-stats-mode="selected" aria-pressed="false">选中日期汇总</button>
            </div>
          </div>
          <div class="table-scroll" tabindex="0">
            <table class="sig-matrix-table">
              <thead>
                <tr>
                  <th>统计窗口</th>
                  <th>有效样本</th>
                  <th>未到期 / 缺失</th>
                  <th>上涨 / 下跌 / 平盘</th>
                  <th>上涨占比</th>
                  <th>平均涨跌</th>
                  <th>中位涨跌</th>
                  <th>最小 / 最大</th>
                </tr>
              </thead>
              <tbody data-sig-horizon-body></tbody>
            </table>
          </div>
        </section>
        <section class="sig-block" aria-label="触发个股明细">
          <div class="section-heading">
            <div>
              <h4 data-sig-events-title>触发个股明细</h4>
              <p class="section-note" data-sig-events-subtitle></p>
            </div>
            <div class="sig-events-actions">
              <input type="search" class="sig-search" data-sig-search placeholder="搜索代码 / 名称 / 拼音" aria-label="搜索触发个股">
              <button type="button" class="btn" data-sig-scope-toggle>查看全部日期</button>
              <button type="button" class="btn" data-sig-send-comparison disabled>送入同图对比</button>
              <button type="button" class="btn" data-sig-add-basket disabled>加入标的篮子</button>
            </div>
          </div>
          <div class="table-scroll" tabindex="0">
            <table class="sig-events-table">
              <thead><tr data-sig-events-head></tr></thead>
              <tbody data-sig-events-body></tbody>
            </table>
          </div>
          <div class="trading-pagination">
            <button type="button" class="btn" data-sig-prev disabled>上一页</button>
            <span data-sig-page>1 / 1</span>
            <button type="button" class="btn" data-sig-next disabled>下一页</button>
          </div>
        </section>
      </div>`;

    const $ = selector => root.querySelector(selector);
    const el = name => $(`[data-sig-${name}]`);

    function showError(message = "") {
      const node = el("error");
      node.textContent = message;
      node.hidden = !message;
    }

    function setStatus(message) {
      el("status").textContent = message;
    }

    function syncRangeInputs() {
      const custom = el("range-mode").value === "custom";
      el("start").disabled = !custom;
      el("end").disabled = !custom;
    }

    function syncActionButtons() {
      el("run").disabled = running;
      el("cancel").disabled = !running;
      const ready = Boolean(result && jobId && !running);
      for (const btn of root.querySelectorAll("[data-sig-export]")) btn.disabled = !ready;
    }

    function readParams() {
      const intVal = (selector, min, max, label) => {
        const raw = $(selector).value.trim();
        const num = Number(raw);
        if (!raw || !Number.isInteger(num) || num < min || num > max) {
          throw new Error(`${label}须为 ${min}—${max} 的整数。`);
        }
        return num;
      };
      const floatVal = (selector, min, max, label) => {
        const raw = $(selector).value.trim();
        const num = Number(raw);
        if (!raw || !Number.isFinite(num) || num < min || num > max) {
          throw new Error(`${label}须为 ${min}—${max} 的数值。`);
        }
        return num;
      };
      const fast = intVal("[data-sig-fast]", 1, 60, "快线周期");
      const mid = intVal("[data-sig-mid]", 2, 120, "回踩线周期");
      const trend = intVal("[data-sig-trend]", 3, 250, "趋势线周期");
      if (!(fast < mid && mid < trend)) {
        throw new Error("均线周期须满足快线＜回踩线＜趋势线。");
      }
      const slopeDays = intVal("[data-sig-slope-days]", 1, 60, "趋势向上跨度");
      const nearPct = floatVal("[data-sig-near-pct]", 0, 20, "贴近上沿容差%");
      const belowPct = floatVal("[data-sig-below-pct]", 0, 20, "允许跌破下沿%");
      const rangeMode = el("range-mode").value;
      const payload = {
        strategy: el("strategy").value,
        adjust: el("adjust").value,
        fast,
        mid,
        trend,
        slopeDays,
        nearPct,
        belowPct,
        excludeSt: el("exclude-st").checked,
        excludeBj: el("exclude-bj").checked,
        dedupeConsecutive: el("dedupe").checked
      };
      if (rangeMode === "custom") {
        const startDate = el("start").value.trim();
        const endDate = el("end").value.trim();
        if (!startDate && !endDate) {
          throw new Error("自定义日期模式下请至少填写开始或结束日期。");
        }
        if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error("开始日期格式无效。");
        if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) throw new Error("结束日期格式无效。");
        if (startDate && endDate && startDate > endDate) throw new Error("开始日期不能晚于结束日期。");
        payload.startDate = startDate || null;
        payload.endDate = endDate || null;
      } else {
        payload.days = Number(rangeMode);
      }
      if (el("scope").value === "list") {
        const scope = getScope?.() || {};
        const codes = Array.isArray(scope.codes)
          ? scope.codes
          : Array.isArray(scope.stocks)
            ? scope.stocks.map(s => s.key).filter(k => /^\d{6}$/.test(k))
            : [];
        if (!codes.length) {
          throw new Error("当前列表范围没有可扫描的股票。");
        }
        payload.codes = codes;
      }
      return payload;
    }

    function clearTimersAndRequests() {
      clearTimeout(pollTimer);
      pollTimer = null;
      jobController?.abort();
      jobController = null;
      eventsController?.abort();
      eventsController = null;
    }

    function cancelBackendJob(id) {
      if (id) {
        request(`/api/strategy-signals/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }).catch(() => {});
      }
    }

    function cancelActiveScan(message = "扫描已取消。") {
      const prevId = jobId;
      const wasRunning = running;
      generation++;
      clearTimersAndRequests();
      running = false;
      el("progress").hidden = true;
      syncActionButtons();
      if (wasRunning) {
        cancelBackendJob(prevId);
        setStatus(message);
      }
    }

    function returnCellMarkup(entry) {
      if (!entry) return '<td class="flat">—</td>';
      if (entry.status === "pending") {
        return `<td class="sig-pending" title="${esc(entry.reason || "尚未到期")}">未到期</td>`;
      }
      if (entry.status !== "valid" || !Number.isFinite(entry.returnPct)) {
        return `<td class="is-missing" title="${esc(entry.reason || "数据缺失")}">—</td>`;
      }
      const cls = signClass(entry.returnPct);
      const title = entry.targetDate ? `截至 ${entry.targetDate}` : entry.startDate && entry.endDate ? `${entry.startDate} → ${entry.endDate}` : "";
      return `<td class="${cls}" title="${esc(title)}">${esc(fmtPct(entry.returnPct))}</td>`;
    }

    function renderKpis() {
      if (!result) return;
      const o = result.overall;
      const cards = [
        ["总触发次数", `${fmtNum(o.totalEvents)} 次`, "flat", `涉及 ${fmtNum(o.uniqueStocks)} 只个股`],
        ["覆盖交易日", `${fmtNum(o.tradingDays)} 日`, "flat", `有触发 ${fmtNum(o.activeDays)} 日`],
        ["近10日 (T-10→T)", fmtRate(o.recent10?.upRate), signClass(o.recent10?.mean), `均幅 ${fmtPct(o.recent10?.mean)} · 样本 ${fmtNum(o.recent10?.valid)}`],
        ["T+1 表现", fmtRate(o.forward?.["1"]?.upRate), signClass(o.forward?.["1"]?.mean), `均幅 ${fmtPct(o.forward?.["1"]?.mean)} · 样本 ${fmtNum(o.forward?.["1"]?.valid)}`],
        ["T+5 表现", fmtRate(o.forward?.["5"]?.upRate), signClass(o.forward?.["5"]?.mean), `均幅 ${fmtPct(o.forward?.["5"]?.mean)} · 样本 ${fmtNum(o.forward?.["5"]?.valid)}`],
        ["T+10 表现", fmtRate(o.forward?.["10"]?.upRate), signClass(o.forward?.["10"]?.mean), `均幅 ${fmtPct(o.forward?.["10"]?.mean)} · 样本 ${fmtNum(o.forward?.["10"]?.valid)}`]
      ];
      el("kpis").innerHTML = cards.map(([title, value, cls, sub]) =>
        `<div class="trading-kpi-card"><span>${esc(title)}</span><strong class="mono ${cls}">${esc(value)}</strong><small>${esc(sub)}</small></div>`
      ).join("");
    }

    function renderReadout(targetDay) {
      if (!result) return;
      const row = result.timeline.find(item => item.date === targetDay) || result.timeline.at(-1);
      if (!row) {
        el("readout").textContent = "暂无时间线数据。";
        return;
      }
      el("readout").textContent = `${row.date} · 触发 ${row.count} 次 / 有效 ${row.eligible} 只（${fmtRate(row.ratePct)}） · 近10日均值 ${fmtPct(row.recent10?.mean)} · T+1 ${fmtPct(row.forward?.["1"]?.mean)} · T+5 ${fmtPct(row.forward?.["5"]?.mean)} · T+10 ${fmtPct(row.forward?.["10"]?.mean)}`;
    }

    function renderTimelineChart() {
      if (!result) return;
      const svg = el("chart");
      const rows = result.timeline || [];
      if (!rows.length) {
        svg.innerHTML = "";
        return;
      }
      const width = 900, height = 220, padLeft = 48, padRight = 14, padTop = 18, padBottom = 28;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;
      const maxCount = Math.max(1, ...rows.map(row => row.count));
      const slotW = plotW / rows.length;
      const barW = Math.max(2, Math.min(18, slotW * 0.72));
      const ticks = [0, Math.round(maxCount / 2), maxCount];

      const grid = [...new Set(ticks)].map(tick => {
        const y = padTop + plotH - (tick / maxCount) * plotH;
        return `<line x1="${padLeft}" x2="${width - padRight}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="grid-line"/>`
          + `<text x="${padLeft - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="axis-text">${tick}</text>`;
      }).join("");

      const bars = rows.map((row, idx) => {
        const xCenter = padLeft + (idx + 0.5) * slotW;
        const barH = row.count ? Math.max(2, (row.count / maxCount) * plotH) : 0;
        const y = padTop + plotH - barH;
        const selected = row.date === selectedDate;
        return `<g class="sig-bar-group" data-sig-date="${esc(row.date)}">
          <rect x="${(padLeft + idx * slotW).toFixed(2)}" y="${padTop}" width="${slotW.toFixed(2)}" height="${plotH}" fill="transparent"/>
          <rect class="sig-bar${selected ? " is-selected" : ""}${row.count === 0 ? " is-zero" : ""}" x="${(xCenter - barW / 2).toFixed(2)}" y="${(row.count ? y : padTop + plotH - 1).toFixed(2)}" width="${barW.toFixed(2)}" height="${(row.count ? barH : 1).toFixed(2)}" rx="1.5"><title>${esc(`${row.date}：${row.count} 次（有效 ${row.eligible} 只）`)}</title></rect>
        </g>`;
      }).join("");

      const midRow = rows[Math.floor((rows.length - 1) / 2)];
      const xLabels = [
        `<text x="${padLeft}" y="${height - 8}" class="axis-text">${esc(rows[0].date)}</text>`,
        rows.length > 2 ? `<text x="${(padLeft + plotW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" class="axis-text">${esc(midRow.date)}</text>` : "",
        rows.length > 1 ? `<text x="${width - padRight}" y="${height - 8}" text-anchor="end" class="axis-text">${esc(rows.at(-1).date)}</text>` : ""
      ].join("");

      svg.innerHTML = grid + bars + xLabels;
      renderReadout(hoverDate || selectedDate);
    }

    function renderHorizonTable() {
      if (!result) return;
      for (const btn of root.querySelectorAll("[data-sig-stats-mode]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.sigStatsMode === statsMode));
      }
      const selectedRow = result.timeline.find(item => item.date === selectedDate);
      const source = statsMode === "selected"
        ? (eventsData && eventsData.date === selectedDate && eventsData.summary ? eventsData.summary : selectedRow)
        : result.overall;
      el("horizon-note").textContent = statsMode === "selected"
        ? `当前查看：${selectedDate || "—"} 当日触发信号表现${searchText.trim() && eventsData?.date === selectedDate ? "（已按搜索词过滤）" : ""}；共同交易日历统计，未到期与缺数据不补值。`
        : `当前查看：${result.meta.startDate} 至 ${result.meta.endDate} 全部 ${fmtNum(result.overall.totalEvents)} 次触发汇总；共同交易日历统计，未到期与缺数据不补值。`;

      const specs = [
        ["近10日 (T-10→T)", source?.recent10],
        ...horizons.map(k => [`T+${k}`, source?.forward?.[k]])
      ];
      el("horizon-body").innerHTML = specs.map(([label, stat]) => {
        const s = stat || { valid: 0, pending: 0, missing: 0, up: 0, down: 0, flat: 0, upRate: null, mean: null, median: null, min: null, max: null };
        const rateWidth = Number.isFinite(s.upRate) ? Math.max(0, Math.min(100, s.upRate)) : 0;
        const meanCls = signClass(s.mean);
        const medianCls = signClass(s.median);
        return `<tr>
          <td><strong>${esc(label)}</strong></td>
          <td class="mono">${fmtNum(s.valid)}</td>
          <td class="mono">${fmtNum(s.pending)} / ${fmtNum(s.missing)}</td>
          <td class="mono"><span class="up">${s.up}</span> / <span class="down">${s.down}</span> / <span>${s.flat}</span></td>
          <td><span class="sig-rate-cell"><span class="sig-rate-track"><span class="sig-rate-fill" style="width:${rateWidth.toFixed(1)}%"></span></span><span class="mono">${esc(fmtRate(s.upRate))}</span></span></td>
          <td class="mono ${meanCls}">${esc(fmtPct(s.mean))}</td>
          <td class="mono ${medianCls}">${esc(fmtPct(s.median))}</td>
          <td class="mono">${esc(fmtPct(s.min))} / ${esc(fmtPct(s.max))}</td>
        </tr>`;
      }).join("");
    }

    function renderEventsTable() {
      if (!result) return;
      const p = result.meta.params;
      const showingAll = eventsScopeDate === "all";
      el("scope-toggle").textContent = showingAll ? `回到选中日 (${selectedDate || "—"})` : "查看全部日期";
      const total = eventsData?.total ?? 0;
      el("events-title").textContent = showingAll ? `全部触发个股明细 · 共 ${fmtNum(total)} 条` : `${selectedDate || "—"} 触发个股明细 · ${fmtNum(total)} 条`;
      el("events-subtitle").textContent = `均线 MA${p.fast} / MA${p.mid} / MA${p.trend} · 贴近区间 [−${p.belowPct}%, +${p.nearPct}%] · 点击股票名称打开K线精研。`;

      el("events-head").innerHTML = [
        "股票", "触发日", "收盘", `MA${p.fast}/${p.mid}/${p.trend}`, "5-10偏离", "近10日",
        ...horizons.map(k => `T+${k}`)
      ].map(label => `<th scope="col">${esc(label)}</th>`).join("");

      const rows = eventsData?.rows || [];
      el("events-body").innerHTML = rows.length
        ? rows.map(row => `<tr>
            <td><button type="button" class="text-button sig-stock-link" data-sig-open-stock="${esc(row.key)}">${esc(row.name)} <small class="mono">${esc(row.code)}</small></button></td>
            <td class="mono">${esc(row.date)}</td>
            <td class="mono">${esc(fmtPrice(row.close))}</td>
            <td class="mono">${esc(`${fmtPrice(row.maFast)} / ${fmtPrice(row.maMid)} / ${fmtPrice(row.maTrend)}`)}</td>
            <td class="mono">${esc(fmtPct(row.gapPct))}</td>
            ${returnCellMarkup(row.recent10)}
            ${horizons.map(k => returnCellMarkup(row.forward?.[k])).join("")}
          </tr>`).join("")
        : `<tr><td colspan="16" class="quotes-empty">${searchText.trim() ? "当前搜索词无匹配触发记录。" : "该日没有满足条件的触发记录，可点击上方时间线其他柱条查看。"}</td></tr>`;

      const pages = Math.max(1, Math.ceil(total / pageLimit));
      const currentPage = Math.min(pages, Math.floor(eventsOffset / pageLimit) + 1);
      el("page").textContent = `${currentPage} / ${pages} · 共 ${fmtNum(total)} 条`;
      el("prev").disabled = eventsOffset <= 0;
      el("next").disabled = eventsOffset + pageLimit >= total;

      const keys = [...new Set(rows.map(row => row.key))];
      el("send-comparison").disabled = !keys.length;
      el("add-basket").disabled = !keys.length;
    }

    async function loadEvents(version = generation) {
      if (!result || !jobId) return;
      eventsController?.abort();
      const abort = new AbortController();
      eventsController = abort;
      const scopeDate = eventsScopeDate === "all" ? "all" : (selectedDate || "all");
      const query = new URLSearchParams({
        date: scopeDate,
        search: searchText.trim(),
        offset: String(eventsOffset),
        limit: String(pageLimit)
      });
      try {
        const payload = await request(`/api/strategy-signals/jobs/${encodeURIComponent(jobId)}/events?${query.toString()}`, {
          signal: abort.signal
        });
        if (version !== generation || abort.signal.aborted) return;
        eventsData = payload;
        renderHorizonTable();
        renderEventsTable();
      } catch (err) {
        if (abort.signal.aborted || err?.cancelled || version !== generation) return;
        setStatus(err?.message || "加载触发明细失败。");
      } finally {
        if (eventsController === abort) eventsController = null;
      }
    }

    function selectDate(date, { keepAllScope = false } = {}) {
      if (!result || !date) return;
      selectedDate = date;
      if (!keepAllScope) eventsScopeDate = date;
      eventsOffset = 0;
      renderTimelineChart();
      renderHorizonTable();
      void loadEvents();
    }

    async function observeJob(id, version) {
      if (version !== generation) return;
      try {
        const payload = await request(`/api/strategy-signals/jobs/${encodeURIComponent(id)}`, {
          signal: jobController.signal
        });
        if (version !== generation || jobController?.signal.aborted) return;
        const progress = el("progress").querySelector("progress");
        progress.max = Math.max(1, payload.total || 1);
        progress.value = payload.processed || 0;
        el("progress-text").textContent = `${payload.phase || "正在扫描"} · ${fmtNum(payload.processed || 0)} / ${fmtNum(payload.total || 0)} 只 · 命中 ${fmtNum(payload.hits || 0)} 次`;

        if (payload.status === "failed") {
          running = false;
          el("progress").hidden = true;
          syncActionButtons();
          setStatus(payload.error || "策略信号扫描失败。");
          return;
        }
        if (payload.status === "cancelled") {
          running = false;
          el("progress").hidden = true;
          syncActionButtons();
          setStatus("扫描已取消。");
          return;
        }
        if (payload.status === "complete") {
          running = false;
          el("progress").hidden = true;
          result = payload;
          selectedDate = payload.defaultDate || payload.timeline?.at(-1)?.date || null;
          eventsScopeDate = selectedDate;
          eventsOffset = 0;
          hoverDate = null;
          syncActionButtons();
          el("results").hidden = false;
          renderKpis();
          renderTimelineChart();
          renderHorizonTable();
          setStatus(`扫描完成：${payload.meta.startDate} 至 ${payload.meta.endDate} · 扫描 ${fmtNum(payload.meta.scanned)} 只（排除 ${fmtNum(payload.meta.excluded)} 只）· 共命中 ${fmtNum(payload.overall.totalEvents)} 次。`);
          await loadEvents(version);
          return;
        }
        pollTimer = setTimeout(() => { void observeJob(id, version); }, 400);
      } catch (err) {
        if (err?.cancelled || jobController?.signal.aborted || version !== generation) return;
        running = false;
        el("progress").hidden = true;
        syncActionButtons();
        setStatus(err?.message || "策略信号状态查询失败。");
      }
    }

    async function startScan() {
      showError("");
      let payload;
      try {
        payload = readParams();
      } catch (err) {
        showError(err.message);
        return;
      }
      cancelActiveScan();
      const version = ++generation;
      running = true;
      jobController = new AbortController();
      el("progress").hidden = false;
      el("progress").querySelector("progress").value = 0;
      el("progress-text").textContent = "正在启动策略信号扫描…";
      setStatus("正在扫描本地行情并统计时间线及 T+1～T+10 涨跌…");
      syncActionButtons();

      try {
        const started = await request("/api/strategy-signals/jobs", {
          method: "POST",
          body: payload,
          signal: jobController.signal
        });
        if (version !== generation || jobController.signal.aborted) {
          cancelBackendJob(started?.id);
          return;
        }
        jobId = started.id;
        await observeJob(jobId, version);
      } catch (err) {
        if (err?.cancelled || jobController?.signal.aborted || version !== generation) return;
        running = false;
        el("progress").hidden = true;
        syncActionButtons();
        setStatus(err?.message || "启动策略信号扫描失败。");
      }
    }

    async function downloadCsv(kind) {
      if (!result || !jobId) return;
      try {
        const params = new URLSearchParams({ kind });
        if (kind === "events" && eventsScopeDate !== "all" && selectedDate) params.set("date", selectedDate);
        const blob = await request(`/api/strategy-signals/jobs/${encodeURIComponent(jobId)}/export?${params.toString()}`, {
          responseKind: "blob"
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `kline30-strategy-signals-${kind}-${selectedDate || "all"}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        setStatus(err?.message || "导出 CSV 失败。");
      }
    }

    el("range-mode").addEventListener("change", syncRangeInputs);
    el("form").addEventListener("submit", event => {
      event.preventDefault();
      void startScan();
    });
    el("cancel").addEventListener("click", () => cancelActiveScan("扫描已取消。"));

    root.addEventListener("click", event => {
      const exportBtn = event.target.closest("[data-sig-export]");
      if (exportBtn) { void downloadCsv(exportBtn.dataset.sigExport); return; }

      const modeBtn = event.target.closest("[data-sig-stats-mode]");
      if (modeBtn) {
        statsMode = modeBtn.dataset.sigStatsMode;
        renderHorizonTable();
        return;
      }

      const barGroup = event.target.closest("[data-sig-date]");
      if (barGroup) {
        selectDate(barGroup.dataset.sigDate);
        return;
      }

      const stockBtn = event.target.closest("[data-sig-open-stock]");
      if (stockBtn) {
        openStock?.(stockBtn.dataset.sigOpenStock);
        return;
      }

      if (event.target.closest("[data-sig-scope-toggle]")) {
        eventsScopeDate = eventsScopeDate === "all" ? selectedDate : "all";
        eventsOffset = 0;
        void loadEvents();
        return;
      }

      if (event.target.closest("[data-sig-prev]")) {
        eventsOffset = Math.max(0, eventsOffset - pageLimit);
        void loadEvents();
        return;
      }
      if (event.target.closest("[data-sig-next]")) {
        eventsOffset += pageLimit;
        void loadEvents();
        return;
      }

      if (event.target.closest("[data-sig-send-comparison]")) {
        const keys = [...new Set((eventsData?.rows || []).map(row => row.key))];
        if (keys.length) onSendComparison?.(keys);
        return;
      }
      if (event.target.closest("[data-sig-add-basket]")) {
        const keys = [...new Set((eventsData?.rows || []).map(row => row.key))];
        if (keys.length) onAddBasket?.(keys);
      }
    });

    el("chart").addEventListener("pointermove", event => {
      const group = event.target.closest("[data-sig-date]");
      if (!group || group.dataset.sigDate === hoverDate) return;
      hoverDate = group.dataset.sigDate;
      renderReadout(hoverDate);
    });
    el("chart").addEventListener("pointerleave", () => {
      hoverDate = null;
      renderReadout(selectedDate);
    });
    el("chart").addEventListener("keydown", event => {
      if (!result?.timeline?.length || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const dates = result.timeline.map(row => row.date);
      const cur = Math.max(0, dates.indexOf(selectedDate));
      const next = event.key === "Home" ? 0
        : event.key === "End" ? dates.length - 1
          : Math.max(0, Math.min(dates.length - 1, cur + (event.key === "ArrowLeft" ? -1 : 1)));
      if (dates[next] !== selectedDate) selectDate(dates[next]);
    });

    el("search").addEventListener("input", () => {
      searchText = el("search").value;
      eventsOffset = 0;
      void loadEvents();
    });

    syncRangeInputs();
    syncActionButtons();

    return {
      deactivate() { cancelActiveScan(); },
      getSnapshot: () => result,
      syncAdjustment() {
        const current = getAdjustment?.();
        if (!running && !result && ["qfq", "hfq", "none"].includes(current)) {
          el("adjust").value = current;
        }
      }
    };
  }

  window.createStrategySignals = createStrategySignals;
})();
