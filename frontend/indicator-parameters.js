/* Daily reference periods and independently editable chart-timeframe overrides. */
(() => {
  "use strict";
  const ratios = { "5": 48, "15": 16, "30": 8, "60": 4, "120": 2, day: 1, week: 1 / 5, month: 1 / 20, cycle: 1 };
  const periodNames = { "5": "5分钟", "15": "15分钟", "30": "30分钟", "60": "60分钟", "120": "120分钟", day: "日线", week: "周线", month: "月线", cycle: "涨跌段" };
  const field = (label, value, options = {}) => ({ label, value, minimum: 1, type: "period", ...options });
  const numberField = (label, value, minimum = .01, maximum = 100) => field(label, value, { type: "number", minimum, maximum, step: .01 });
  const definitions = {
    ma: { label: "均线 MA / EMA / WMA / HMA / DEMA / TEMA", fields: { periods: field("均线周期", [5, 10, 20, 60], { maxItems: 8, className: "indicator-periods" }) } },
    vwma: { label: "VWMA", fields: { periods: field("VWMA周期", [5, 20, 60], { maxItems: 8, className: "indicator-vwma-periods" }) } },
    regression: { label: "线性回归", fields: { period: field("回归周期1", 20, { minimum: 2, className: "indicator-regression-period" }), period2: field("回归周期2", 60, { minimum: 2, className: "indicator-regression-period-2" }) } },
    gmma: { label: "顾比 GMMA", fields: { short: field("短期周期（6组）", [3, 5, 8, 10, 12, 15], { count: 6 }), long: field("长期周期（6组）", [30, 35, 40, 45, 50, 60], { count: 6 }) } },
    bbi: { label: "BBI", fields: { periods: field("周期（4组）", [3, 6, 12, 24], { count: 4 }) } },
    boll: { label: "BOLL", fields: { period: field("周期", 20) } },
    fearGreedAtr: { label: "恐贪 ATR", barPeriods: true, note: "恐慌线＝EMA−倍数×ATR，贪婪线＝EMA＋倍数×ATR（推荐初始方案）。周期按当前图表K线根数，不按日线时长换算；仅EMA跟随价格来源，ATR始终使用真实高低价和前收。参数为可修改初始值，未经优化。", fields: { period: field("EMA周期（根）", 20), atrPeriod: field("ATR周期（根）", 14), multiplier: numberField("ATR倍数", 2) } },
    fearGreedBoll: { label: "恐贪布林", barPeriods: true, note: "恐慌线＝MA−倍数×总体标准差，贪婪线＝MA＋倍数×总体标准差。均线和标准差使用同一周期及价格来源；周期按当前图表K线根数，不按日线时长换算。参数为可修改初始值，未经优化。", fields: { period: field("MA及标准差周期（根）", 20), multiplier: numberField("标准差倍数", 2) } },
    fearGreedPercent: { label: "恐贪百分比", barPeriods: true, note: "恐慌线＝EMA×（1−偏离幅度%），贪婪线＝EMA×（1＋偏离幅度%）。周期按当前图表K线根数，不按日线时长换算。参数为可修改初始值，未经优化。", fields: { period: field("EMA周期（根）", 20), percent: numberField("偏离幅度（%）", 10, 0, 1000) } },
    donchian: { label: "唐奇安 DC", fields: { period: field("周期", 20) } },
    zigzag: { label: "ZigZag转向线", note: "按所选价格相对最近极值的反向变化确认转折；默认收盘价、5%。达到阈值时回补此前转折点，实线为已确认段，虚线为待确认末段；末段随新行情重绘，仅用于走势复盘。百分比不随K线周期换算。", fields: { deviation: numberField("转向幅度（%）", 5, .01, 99.99) } },
    macd: { label: "MACD", fields: { fast: field("快周期", 12), slow: field("慢周期", 26, { minimum: 2 }), signal: field("信号周期", 9) } },
    kdj: { label: "KDJ", fields: { period: field("RSV周期", 9), k: field("K平滑周期", 3), d: field("D平滑周期", 3) } },
    volume: { label: "成交量均线", fields: { periods: field("均量周期", [5, 10, 20], { maxItems: 4 }) } },
    amount: { label: "成交额均线", fields: { periods: field("均额周期", [5, 10, 20], { maxItems: 4 }) } },
    rsi: { label: "RSI", fields: { periods: field("周期", [6, 12, 24], { maxItems: 4 }) } },
    cci: { label: "CCI", fields: { period: field("周期", 20) } },
    wr: { label: "W&R", fields: { periods: field("周期", [6, 10], { maxItems: 4 }) } },
    obv: { label: "OBV", fields: { signal: field("均线周期", 30) } },
    atr: { label: "ATR", fields: { period: field("周期", 14) } },
    bias: { label: "BIAS", fields: { periods: field("周期（3组）", [6, 12, 24], { count: 3 }) } },
    rangeReturn: { label: "区间涨幅", fields: { periods: field("比较周期（4组）", [5, 9, 20, 30], { count: 4, className: "indicator-return-periods" }) } },
    dmi: { label: "DMI", fields: { period: field("平滑及ADXR间隔", 14) } },
    roc: { label: "ROC", fields: { period: field("比较周期", 12), signal: field("均线周期", 6) } },
    mtm: { label: "MTM", fields: { period: field("比较周期", 12), signal: field("均线周期", 6) } },
    trix: { label: "TRIX", fields: { period: field("EMA周期", 12), signal: field("信号周期", 9) } },
    mfi: { label: "MFI", fields: { period: field("周期", 14) } },
    cmf: { label: "CMF", fields: { period: field("周期", 20) } },
    psy: { label: "PSY", fields: { period: field("比较周期", 12), signal: field("均线周期", 6) } },
    supertrend: { label: "Supertrend", fields: { period: field("ATR周期", 10), multiplier: numberField("ATR倍数", 3) } },
    chandelier: { label: "ATR吊灯线", fields: { period: field("最高价周期", 22), atrPeriod: field("ATR周期", 14), multiplier: numberField("ATR倍数", 3) } },
    pullback: { label: "缩量回踩后放量", fields: { window: field("准备状态有效期", 5), volumePeriod: field("此前均量周期", 20), near: numberField("均线下方范围%", 2, .01, 20), shrink: numberField("缩量倍数", .7, .01, .99), expand: numberField("放量倍数", 1.5, 1) } },
    maPullback: { label: "60日向上·5日回踩10日", note: "趋势线当前值严格大于此前斜率跨度根（向上）；前一根快线高于回踩线，且当前根快线向回踩线收敛并落入[−下沿容差%, 贴近上沿%]区间。", fields: { fast: field("快线周期", 5), mid: field("回踩线周期", 10, { minimum: 2 }), trend: field("趋势线周期", 60, { minimum: 3 }), slopeDays: field("趋势向上跨度", 1), nearPct: numberField("贴近上沿容差%", 1, 0, 20), belowPct: numberField("允许跌破下沿%", 0, 0, 20) } },
    squeeze: { label: "布林收窄突破", fields: { lookback: field("此前最低带宽周期", 120), window: field("准备状态有效期", 10), tolerance: numberField("最低带宽倍数", 1.2, 1), volumePeriod: field("此前均量周期", 20), expand: numberField("放量倍数", 1.2, 1) } },
    stall: { label: "高低点停滞反转", note: "新高、新低严格比较此前N根，不含当前根，相等不归零。新低当根计数0，之后Y根不创新低，且窗口内较早高点到低点的跌幅、低点到当前收盘的反弹均达门槛才买入；任一锚点离开最近N根后失效。买入成交当根退出计数0，之后X根不创新高则卖出，创新高归零。每轮反弹只买一次，卖出后等待新的区间新低；反向互换整组条件，退出侧计数也从买入成交后开始。", fields: {
      lookback: field("比较窗口 N", 20, { minimum: 3 }), sellWait: field("不创新高等待 X", 5), buyWait: field("不创新低等待 Y", 3),
      minDrop: numberField("前期跌幅%", 10, 0, 99.99), minRebound: numberField("反弹幅度%", 5, 0, 1000)
    } },
    indexTrend: { label: "大盘与行业 · 日线EMA", reference: true, fields: { fast: field("快周期", 20), slow: field("慢周期", 60) } },
    frameTrend: { label: "高一级周期 · EMA", reference: true, fields: { fast: field("快周期", 20), slow: field("慢周期", 60) } }
  };
  const groupFor = kind => kind === "listMacd" ? "macd" : ["sma", "ema", "wma", "hma", "dema", "tema"].includes(kind) ? "ma" : Object.hasOwn(definitions, kind) ? kind : null;
  const defaults = () => Object.fromEntries(Object.entries(definitions).map(([group, info]) => [group,
    Object.fromEntries(Object.entries(info.fields).map(([key, info]) => [key, Array.isArray(info.value) ? [...info.value] : info.value]))]));
  function normalizeGroup(group, value, maximum) {
    const definition = definitions[group];
    if (!definition || !value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !Object.hasOwn(definition.fields, key))) throw new Error("指标参数设置无效。");
    const result = {};
    for (const [key, info] of Object.entries(definition.fields)) {
      const data = value[key], limit = info.type === "number" ? info.maximum : maximum;
      const valid = n => Number.isFinite(n) && (info.type === "number" || Number.isInteger(n)) && n >= info.minimum && n <= limit;
      if (Array.isArray(info.value)) {
        if (!Array.isArray(data) || !data.length || (info.count && data.length !== info.count)
          || (info.maxItems && data.length > info.maxItems) || data.some(n => !valid(n))) {
          throw new Error(definition.label + " · " + info.label + "须为" + info.minimum + "—" + maximum + "的整数"
            + (info.count ? "，须填写" + info.count + "组。" : "，最多" + info.maxItems + "条。"));
        }
        // Composite indices retain repeated terms and their original weights.
        result[key] = (info.count ? [...data] : [...new Set(data)]).sort((a, b) => a - b);
      } else {
        if (!valid(data)) throw new Error(definition.label + " · " + info.label + "须为" + info.minimum + "—" + limit + (info.type === "number" ? "的数值。" : "的整数。"));
        result[key] = data;
      }
    }
    if (["macd", "indexTrend", "frameTrend"].includes(group) && result.fast >= result.slow) throw new Error(definition.label + "慢周期必须大于快周期。");
    if (group === "maPullback" && !(result.fast < result.mid && result.mid < result.trend)) throw new Error("60日向上·5日回踩10日须满足快线周期＜回踩线周期＜趋势线周期。");
    if (group === "stall" && result.lookback < result.buyWait + 2) throw new Error("高低点停滞反转的比较窗口N必须至少为不创新低等待Y＋2，以保留较早高点和低点。");
    return result;
  }
  function normalizeDaily(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(definitions, key))) throw new Error("日线基准参数无效。");
    const initial = defaults();
    return Object.fromEntries(Object.keys(definitions).map(group => [group, normalizeGroup(group,
      upgradeReturnPeriods(group, value[group] === undefined ? initial[group] : value[group]), 250)]));
  }
  function upgradeReturnPeriods(group, value, period = "day") {
    // Older saved settings have three return windows; retain them and add 30 days.
    if (group === "rangeReturn" && Array.isArray(value?.periods) && value.periods.length === 3) {
      return { ...value, periods: [...value.periods, Math.max(1, Math.round(30 * ratios[period]))] };
    }
    return value;
  }
  function normalizeOverrides(value = {}) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("各周期参数无效。");
    const result = {};
    for (const [period, groups] of Object.entries(value)) {
      if (period === "day" || !Object.hasOwn(ratios, period) || !groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("自定义K线周期无效。");
      result[period] = Object.fromEntries(Object.entries(groups).map(([group, data]) => [group, normalizeGroup(group, upgradeReturnPeriods(group, data, period), 12000)]));
    }
    return result;
  }
  function migrate(value) {
    if (value.version === 3 || value.version === 4) return { dailyParameters: normalizeDaily(value.dailyParameters), periodOverrides: normalizeOverrides(value.periodOverrides) };
    if (value.version === 2) {
      const upgrade = (groups, daily = false) => {
        if (!groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("指标参数设置无效。");
        const result = { ...groups };
        for (const kind of ["rsi", "wr"]) {
          if (result[kind]) {
            const { period, ...rest } = result[kind];
            result[kind] = period === undefined ? rest : { ...rest, periods: [period] };
          } else if (daily) result[kind] = { periods: [14] };
        }
        return result;
      };
      return { dailyParameters: normalizeDaily(upgrade(value.dailyParameters, true)),
        periodOverrides: normalizeOverrides(Object.fromEntries(Object.entries(value.periodOverrides || {}).map(([period, groups]) => [period, upgrade(groups)]))) };
    }
    if (value.version !== undefined) throw new Error("指标参数版本无效。");
    const daily = defaults();
    daily.rsi = { periods: [14] }; daily.wr = { periods: [14] };
    daily.ma = { periods: value.periods };
    daily.vwma = { periods: value.vwmaPeriods === undefined ? [5, 20, 60] : value.vwmaPeriods };
    daily.regression = { period: value.regressionPeriod, period2: value.regressionPeriod2 === undefined ? 60 : value.regressionPeriod2 };
    return { dailyParameters: normalizeDaily(daily), periodOverrides: {} };
  }
  function resolveParameters(settings, period) {
    if (!Object.hasOwn(ratios, period)) throw new Error("指标K线周期无效。");
    const result = {};
    for (const [group, definition] of Object.entries(definitions)) {
      const override = settings.periodOverrides?.[period]?.[group];
      if (override) { result[group] = { ...override }; continue; }
      const base = settings.dailyParameters[group];
      result[group] = Object.fromEntries(Object.entries(definition.fields).map(([key, info]) => {
        const convert = n => info.type === "number" || definition.barPeriods ? n : Math.max(info.minimum, Math.round(n * ratios[period]));
        return [key, Array.isArray(base[key]) ? base[key].map(convert) : convert(base[key])];
      }));
      if (["macd", "indexTrend", "frameTrend"].includes(group)) result[group].slow = Math.max(result[group].slow, result[group].fast + 1);
      if (group === "maPullback") {
        result[group].mid = Math.max(result[group].mid, result[group].fast + 1);
        result[group].trend = Math.max(result[group].trend, result[group].mid + 1);
      }
      if (group === "stall") result[group].lookback = Math.max(result[group].lookback, result[group].buyWait + 2);
    }
    return result;
  }
  function applyParameters(settings, period, groups) {
    if (!Object.hasOwn(ratios, period)) throw new Error("指标K线周期无效。");
    const validated = Object.fromEntries(Object.entries(groups).map(([group, value]) => [group, normalizeGroup(group, value, period === "day" ? 250 : 12000)]));
    if (period !== "day") return { ...settings, periodOverrides: { ...settings.periodOverrides, [period]: { ...settings.periodOverrides[period], ...validated } } };
    // Bar-count channels keep independent timeframe overrides even when a daily
    // duration baseline is edited. Existing duration-based groups still reset.
    const resetConverted = Object.keys(validated).some(group => !definitions[group].barPeriods);
    const periodOverrides = resetConverted ? Object.fromEntries(Object.entries(settings.periodOverrides).flatMap(([frame, groups]) => {
      const retained = Object.fromEntries(Object.entries(groups).filter(([group]) => definitions[group].barPeriods));
      return Object.keys(retained).length ? [[frame, retained]] : [];
    })) : settings.periodOverrides;
    return { ...settings, dailyParameters: { ...settings.dailyParameters, ...validated }, periodOverrides };
  }
  function clearOverrides(settings, period, groups = null) {
    const overrides = { ...settings.periodOverrides };
    if (groups) overrides[period] = Object.fromEntries(Object.entries(overrides[period] || {}).filter(([group]) => !groups.includes(group)));
    if (!groups || !Object.keys(overrides[period]).length) delete overrides[period];
    return { ...settings, periodOverrides: overrides };
  }
  const summary = (group, values) => group === "fearGreedAtr" ? `EMA${values.period} ± ${values.multiplier}×ATR${values.atrPeriod}`
    : group === "fearGreedBoll" ? `MA${values.period} ± ${values.multiplier}×标准差${values.period}`
      : group === "fearGreedPercent" ? `EMA${values.period} ± ${values.percent}%`
        : Object.keys(definitions[group].fields).map(key => Array.isArray(values[key])
          ? (group === "bbi" ? values[key] : [...new Set(values[key])]).join("/") : values[key]).join(" · ");
  function name(kind, names, parameters) {
    const group = groupFor(kind);
    return names[kind] + (group ? " (" + summary(group, parameters[group]) + ")" : "");
  }
  // Price roles are independent of duration parameters and shared by all consumers.
  const priceNames = { original: "原定义", inherit: "跟随全局", high: "最高价", low: "最低价", open: "开盘价", close: "收盘价" };
  const priceFields = { high: "h", low: "l", open: "o", close: "c" };
  const roleNames = { price: "当前价格", price2: "第二条回归价格", high: "高价输入", low: "低价输入" };
  const priceRoles = Object.fromEntries(["sma", "ema", "wma", "hma", "dema", "tema", "gmma", "vwma", "bbi", "boll", "macd", "rsi", "roc", "mtm", "trix", "psy", "obv", "bias", "rangeReturn", "pullback", "maPullback", "squeeze", "indexTrend", "frameTrend", "selectedPrice", "color"].map(kind => [kind, { price: "close" }]));
  priceRoles.regression = { price: "close", price2: "close" };
  priceRoles.zigzag = { price: "close" };
  for (const kind of ["fearGreedAtr", "fearGreedBoll", "fearGreedPercent"]) priceRoles[kind] = { price: "close" };
  for (const kind of ["kdj", "wr", "atr", "dmi", "cci", "mfi", "cmf", "donchian", "supertrend", "chandelier", "stall"]) priceRoles[kind] = { price: "close", high: "high", low: "low" };
  priceRoles.recordHigh = { price: "high" }; priceRoles.recordLow = { price: "low" };
  const defaultPriceSources = () => ({ default: "original", overrides: {} });
  function normalizePriceSources(value = defaultPriceSources()) {
    const object = item => item && typeof item === "object" && !Array.isArray(item);
    if (!object(value) || Object.keys(value).some(key => !["default", "overrides"].includes(key))) throw new Error("价格来源配置无效。");
    const source = value.default === undefined ? "original" : value.default, overrides = value.overrides === undefined ? {} : value.overrides;
    if (!["original", ...Object.keys(priceFields)].includes(source) || !object(overrides)) throw new Error("全局价格来源须选择沿用原定义、最高、最低、开盘或收盘。");
    const result = {};
    for (const kind of Object.keys(overrides).sort()) {
      const roles = overrides[kind];
      if (!Object.hasOwn(priceRoles, kind) || !object(roles)) throw new Error("指标价格来源无效：" + kind);
      result[kind] = {};
      for (const role of Object.keys(roles).sort()) {
        if (!Object.hasOwn(priceRoles[kind], role) || typeof roles[role] !== "string" || !Object.hasOwn(priceNames, roles[role])) throw new Error("指标价格角色或来源无效：" + kind + " · " + role);
        result[kind][role] = roles[role];
      }
    }
    return { default: source, overrides: result };
  }
  function resolvePriceSource(settings, kind, role = "price") {
    const original = Object.hasOwn(priceRoles, kind) ? priceRoles[kind][role] : null;
    if (!original) throw new Error("指标价格角色无效：" + kind + " · " + role);
    const config = settings.priceSources || defaultPriceSources();
    let source = config.overrides?.[kind]?.[role] ?? (["high", "low"].includes(role) ? "original" : "inherit");
    if (source === "inherit") source = config.default ?? "original";
    return source === "original" ? original : source;
  }
  function priceValues(bars, settings, kind, role = "price") {
    const field = priceFields[resolvePriceSource(settings, kind, role)];
    return bars.map(bar => Number.isFinite(bar[field]) ? bar[field] : null);
  }
  function priceBars(bars, settings, kind) {
    const roles = priceRoles[kind], source = resolvePriceSource(settings, kind);
    if (!roles.high && source === "close") return bars;
    const current = priceValues(bars, settings, kind);
    const high = roles.high ? priceValues(bars, settings, kind, "high") : null;
    const low = roles.low ? priceValues(bars, settings, kind, "low") : null;
    const previousField = { close: "Close", open: "Open", high: "High", low: "Low" }[source];
    return bars.map((bar, i) => {
      const invalid = high && low && (!Number.isFinite(high[i]) || !Number.isFinite(low[i]) || high[i] < low[i]);
      return { ...bar, c: invalid ? null : current[i], previousClose: bar["previous" + previousField] ?? null,
        previousPeriodClose: bar["previousPeriod" + previousField] ?? null,
        ...(high ? { h: invalid ? null : high[i], l: invalid ? null : low[i] } : {}) };
    });
  }
  function priceSummary(settings, kind) {
    if (!Object.hasOwn(priceRoles, kind)) return "";
    return Object.keys(priceRoles[kind]).map(role => (Object.keys(priceRoles[kind]).length > 1 ? roleNames[role] + "：" : "") + priceNames[resolvePriceSource(settings, kind, role)]).join(" / ");
  }
  function priceWarnings(bars, settings, kind) {
    if (!priceRoles[kind]?.high) return [];
    const high = priceValues(bars, settings, kind, "high"), low = priceValues(bars, settings, kind, "low");
    return high.some((value, i) => Number.isFinite(value) && Number.isFinite(low[i]) && value < low[i])
      ? ["高价输入低于低价输入，该指标对应样本留空；请检查价格来源。"] : [];
  }
  function regressionLines(settings, p) {
    const rows = [p.regression.period, p.regression.period2].map((period, index) => ({ period, index, role: index ? "price2" : "price",
      source: resolvePriceSource(settings, "regression", index ? "price2" : "price") }));
    return rows.filter((row, i) => !i || row.period !== rows[0].period || row.source !== rows[0].source).sort((a, b) => a.period - b.period || a.index - b.index);
  }
  const api = { ratios, periodNames, definitions, defaults, groupFor, normalizeGroup, normalizeDaily, normalizeOverrides, migrate, resolveParameters, applyParameters, clearOverrides, summary, name,
    priceNames, priceFields, roleNames, priceRoles, defaultPriceSources, normalizePriceSources, resolvePriceSource, priceValues, priceBars, priceSummary, priceWarnings, regressionLines };
  globalThis.KlineIndicatorParameters = api;
  if (typeof module !== "undefined") module.exports = api;
})();
