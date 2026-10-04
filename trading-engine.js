/* Causal, fractional-unit research simulation. No orders leave this module. */
(() => {
  "use strict";
  const indicators = typeof module !== "undefined" ? require("./chart-indicators.js") : globalThis.KlineIndicators;
  const parameters = typeof module !== "undefined" ? require("./indicator-parameters.js") : globalThis.KlineIndicatorParameters;
  const clone = value => JSON.parse(JSON.stringify(value));
  const operators = { gt: "大于", lt: "小于", gte: "大于等于", lte: "小于等于", crossUp: "上穿", crossDown: "下穿" };
  const templateNames = { ma: "均线交叉", macd: "MACD交叉", rsi: "RSI反转", breakout: "区间突破", ema: "EMA趋势", tripleMa: "三均线趋势", gmma: "顾比趋势", bbi: "BBI多空", regression: "双回归趋势", vwma: "VWMA量价趋势",
    bollBreak: "布林突破", bollReversion: "布林回归", rsiMulti: "多周期RSI", kdj: "KDJ低位交叉", dmi: "DMI趋势", cci: "CCI动量", wr: "W&R反转", roc: "ROC动量", trix: "TRIX交叉", obv: "OBV量价确认", cmf: "CMF资金趋势", mfi: "MFI反转", psy: "PSY多空", volumeBreak: "放量突破" };
  const templateGroups = { "均线与趋势": ["ma", "ema", "tripleMa", "gmma", "bbi", "regression", "vwma"], "突破与通道": ["breakout", "bollBreak", "volumeBreak"],
    "交叉与动量": ["macd", "dmi", "cci", "roc", "trix", "psy"], "反转与摆动": ["rsi", "rsiMulti", "bollReversion", "kdj", "wr", "mfi"], "量价与资金": ["obv", "cmf"] };
  const templateDescriptions = {
    ma: "MA20上穿MA60买入，下穿卖出。", ema: "EMA20上穿EMA60买入，下穿卖出。", tripleMa: "MA5上穿MA20且MA20高于MA60买入；MA5下穿MA20卖出。",
    gmma: "EMA15上穿EMA30且EMA3高于EMA60买入；EMA15下穿EMA30卖出。", bbi: "收盘上穿BBI买入，下穿卖出。", regression: "20根回归线在价格确认下上穿60根回归线买入，下穿卖出。",
    vwma: "VWMA20上穿VWMA60买入，下穿卖出。", macd: "DIF上穿DEA买入，下穿卖出。", rsi: "RSI14上穿30买入，下穿70卖出。", breakout: "收盘突破此前20根最高价买入，跌破此前10根最低价卖出。",
    bollBreak: "收盘高于BOLL20上轨买入，低于中轨卖出。", bollReversion: "收盘上穿BOLL20下轨买入，达到中轨卖出。", rsiMulti: "RSI6上穿RSI12且RSI12高于RSI24买入；RSI6下穿RSI12卖出。",
    kdj: "K在30以下上穿D买入，K下穿D卖出。", dmi: "+DI上穿−DI且ADX大于20买入；+DI下穿−DI卖出。", cci: "CCI20上穿100买入，下穿0卖出。", wr: "W&R14上穿−80买入，下穿−20卖出。",
    roc: "ROC12上穿其MA6信号线买入，下穿卖出。", trix: "TRIX12上穿EMA9信号线买入，下穿卖出。", obv: "OBV上穿MA30且收盘高于MA20买入；OBV下穿MA30卖出。",
    cmf: "CMF20上穿0且收盘高于MA20买入；CMF20下穿0卖出。", mfi: "MFI14上穿20买入，下穿80卖出。", psy: "PSY12上穿50买入，下穿50卖出。",
    volumeBreak: "收盘突破此前20根最高价且成交量高于20根均量买入；跌破此前10根最低价卖出。"
  };
  const volumeEventNames = { volumeBear: "放量阴线", volumeBull: "放量阳线", volumeHigh: "天量 · 量能新高", volumeLow: "地量 · 量能新低", shrinkBear: "缩量阴线", shrinkBull: "缩量阳线" };
  const volumeDefaults = () => ({ volumePeriod: 20, volumeRecordPeriod: 60, volumeMultiplier: 2, shrinkMultiplier: .5, eventRelation: "any",
    takeEvents: { mode: "any", types: [] }, stopEvents: { mode: "any", types: [] } });
  const condition = (left, operator, right) => ({ left, operator, right: typeof right === "string" ? { series: right } : { value: right } });
  function template(kind = "ma") {
    if (!Object.hasOwn(templateNames, kind)) throw new Error("策略模板不存在。");
    const dailyParameters = parameters.defaults();
    dailyParameters.ma.periods = ["breakout", "volumeBreak"].includes(kind) ? [10, 20] : kind === "tripleMa" ? [5, 20, 60] : [20, 60];
    dailyParameters.rsi.periods = [14];
    if (kind === "rsiMulti") dailyParameters.rsi.periods = [6, 12, 24];
    if (kind === "wr") dailyParameters.wr.periods = [14];
    if (kind === "vwma") dailyParameters.vwma.periods = [20, 60];
    if (kind === "volumeBreak") dailyParameters.volume.periods = [20];
    const pairs = {
      ma: [condition("sma:0", "crossUp", "sma:1"), condition("sma:0", "crossDown", "sma:1")],
      macd: [condition("macd:dif", "crossUp", "macd:dea"), condition("macd:dif", "crossDown", "macd:dea")],
      rsi: [condition("rsi:0", "crossUp", 30), condition("rsi:0", "crossDown", 70)],
      breakout: [condition("price:c", "gt", "highest:1"), condition("price:c", "lt", "lowest:0")],
      ema: [condition("ema:0", "crossUp", "ema:1"), condition("ema:0", "crossDown", "ema:1")],
      tripleMa: [[condition("sma:0", "crossUp", "sma:1"), condition("sma:1", "gt", "sma:2")], condition("sma:0", "crossDown", "sma:1")],
      gmma: [[condition("gmma:short5", "crossUp", "gmma:long0"), condition("gmma:short0", "gt", "gmma:long5")], condition("gmma:short5", "crossDown", "gmma:long0")],
      bbi: [condition("price:c", "crossUp", "bbi:value"), condition("price:c", "crossDown", "bbi:value")],
      regression: [[condition("regression:0", "crossUp", "regression:1"), condition("price:c", "gt", "regression:0")], condition("regression:0", "crossDown", "regression:1")],
      vwma: [condition("vwma:0", "crossUp", "vwma:1"), condition("vwma:0", "crossDown", "vwma:1")],
      bollBreak: [condition("price:c", "gt", "boll:upper"), condition("price:c", "lt", "boll:middle")],
      bollReversion: [condition("price:c", "crossUp", "boll:lower"), condition("price:c", "gte", "boll:middle")],
      rsiMulti: [[condition("rsi:0", "crossUp", "rsi:1"), condition("rsi:1", "gt", "rsi:2")], condition("rsi:0", "crossDown", "rsi:1")],
      kdj: [[condition("kdj:k", "crossUp", "kdj:d"), condition("kdj:k", "lt", 30)], condition("kdj:k", "crossDown", "kdj:d")],
      dmi: [[condition("dmi:pdi", "crossUp", "dmi:mdi"), condition("dmi:adx", "gt", 20)], condition("dmi:pdi", "crossDown", "dmi:mdi")],
      cci: [condition("cci:value", "crossUp", 100), condition("cci:value", "crossDown", 0)],
      wr: [condition("wr:0", "crossUp", -80), condition("wr:0", "crossDown", -20)],
      roc: [condition("roc:value", "crossUp", "roc:signal"), condition("roc:value", "crossDown", "roc:signal")],
      trix: [condition("trix:value", "crossUp", "trix:signal"), condition("trix:value", "crossDown", "trix:signal")],
      obv: [[condition("obv:value", "crossUp", "obv:ma"), condition("price:c", "gt", "sma:0")], condition("obv:value", "crossDown", "obv:ma")],
      cmf: [[condition("cmf:value", "crossUp", 0), condition("price:c", "gt", "sma:0")], condition("cmf:value", "crossDown", 0)],
      mfi: [condition("mfi:value", "crossUp", 20), condition("mfi:value", "crossDown", 80)],
      psy: [condition("psy:value", "crossUp", 50), condition("psy:value", "crossDown", 50)],
      volumeBreak: [[condition("price:c", "gt", "highest:1"), condition("volume:value", "gt", "volume:0")], condition("price:c", "lt", "lowest:0")]
    };
    return { version: 1, name: templateNames[kind], parameters: { dailyParameters, periodOverrides: {} },
      entry: { mode: "all", conditions: [pairs[kind][0]].flat() }, exit: { mode: "all", conditions: [pairs[kind][1]].flat() },
      capital: 100000, position: 10, costs: { fee: .03, slippage: .05 }, risk: { stopLoss: null, takeProfit: null, maxBars: null, ...volumeDefaults() } };
  }
  function normalizeStrategy(value) {
    if (!value || value.version !== 1 || typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 50) throw new Error("策略名称须为1—50个字符。");
    const number = (n, min, max, label, integer = false) => {
      if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) throw new Error(label + "无效。");
      return n;
    };
    const side = (data, entry) => {
      if (!data || !["all", "any"].includes(data.mode) || !Array.isArray(data.conditions) || data.conditions.length > 8 || (entry && !data.conditions.length)) throw new Error("买卖条件须选择组合方式，每侧最多8条；买入至少1条。");
      return { mode: data.mode, conditions: data.conditions.map(row => {
        if (!row || typeof row.left !== "string" || !Object.hasOwn(operators, row.operator) || !row.right || Array.isArray(row.right)) throw new Error("策略条件无效。");
        const keys = Object.keys(row.right);
        if (keys.length !== 1 || !(keys[0] === "series" && typeof row.right.series === "string") && !(keys[0] === "value" && Number.isFinite(row.right.value))) throw new Error("比较值须为有效指标或数字。");
        return { left: row.left, operator: row.operator, right: clone(row.right) };
      }) };
    };
    const risk = {};
    for (const key of ["stopLoss", "takeProfit", "maxBars"]) risk[key] = value.risk?.[key] == null ? null : number(value.risk[key], key === "maxBars" ? 1 : .000001, key === "stopLoss" ? 99.999999 : 1000000, { stopLoss: "止损百分比", takeProfit: "止盈百分比", maxBars: "最长持有根数" }[key], key === "maxBars");
    const defaults = volumeDefaults();
    for (const key of ["volumePeriod", "volumeRecordPeriod", "volumeMultiplier", "shrinkMultiplier"]) risk[key] = number(value.risk?.[key] === undefined ? defaults[key] : value.risk[key], key === "volumeMultiplier" ? 1.000001 : .000001,
      key === "shrinkMultiplier" ? .999999 : key.endsWith("Period") ? 250 : 1000, { volumePeriod: "均量基准周期", volumeRecordPeriod: "天量地量周期", volumeMultiplier: "放量倍数", shrinkMultiplier: "缩量倍数" }[key], key.endsWith("Period"));
    risk.eventRelation = value.risk?.eventRelation ?? "any";
    if (!["any", "all"].includes(risk.eventRelation)) throw new Error("百分比与量价条件组合无效。");
    for (const key of ["takeEvents", "stopEvents"]) {
      const events = value.risk?.[key] ?? defaults[key];
      if (!events || !["any", "all"].includes(events.mode) || !Array.isArray(events.types) || events.types.some(type => !Object.hasOwn(volumeEventNames, type))) throw new Error("量价退出条件无效。");
      risk[key] = { mode: events.mode, types: [...new Set(events.types)] };
      if (risk.eventRelation === "all" && events.types.length && risk[key === "takeEvents" ? "takeProfit" : "stopLoss"] === null) throw new Error("共同触发模式须填写对应的止盈或止损百分比。");
    }
    if (!value.parameters?.dailyParameters) throw new Error("策略指标参数缺失。");
    return { version: 1, name: value.name.trim(), parameters: { dailyParameters: parameters.normalizeDaily(value.parameters.dailyParameters), periodOverrides: parameters.normalizeOverrides(value.parameters.periodOverrides) },
      entry: side(value.entry, true), exit: side(value.exit, false), capital: number(value.capital, .01, 1e12, "初始资金"), position: number(value.position, .000001, 100, "仓位比例"),
      costs: { fee: number(value.costs?.fee, 0, 99, "模拟费率"), slippage: number(value.costs?.slippage, 0, 99, "模拟滑点") }, risk };
  }
  function catalog(rawStrategy, period = "day") {
    const strategy = normalizeStrategy(rawStrategy), p = parameters.resolveParameters(strategy.parameters, period), result = [];
    const add = (key, label, kind, output, lookback, group, unit = "") => result.push({ key, label, kind, output, lookback, group, unit });
    for (const [key, label] of [["o", "开盘价"], ["h", "最高价"], ["l", "最低价"], ["c", "收盘价"]]) add("price:" + key, label, "price", key, null, null, "元");
    add("volume:value", "成交量", "volume", "value", null, "volume", "股");
    for (const kind of ["sma", "ema", "wma", "hma", "dema", "tema"]) p.ma.periods.forEach((n, i) => add(kind + ":" + i, (kind === "sma" ? "MA" : kind.toUpperCase()) + n, kind, "value", n, "ma", "元"));
    for (const kind of ["highest", "lowest"]) p.ma.periods.forEach((n, i) => add(kind + ":" + i, "此前" + n + "根" + (kind === "highest" ? "最高价" : "最低价"), kind, "value", n, "ma", "元"));
    p.vwma.periods.forEach((n, i) => add("vwma:" + i, "VWMA" + n, "vwma", "value", n, "vwma", "元"));
    for (const side of ["short", "long"]) p.gmma[side].forEach((n, i) => add("gmma:" + side + i, "顾比" + (side === "short" ? "短" : "长") + n, "ema", "value", n, "gmma", "元"));
    [p.regression.period, p.regression.period2].forEach((n, i) => add("regression:" + i, "回归" + n, "regression", "value", n, "regression", "元"));
    add("bbi:value", "BBI", "bbi", "value", null, "bbi", "元");
    for (const kind of ["boll", "donchian"]) for (const output of ["upper", "middle", "lower"]) add(kind + ":" + output, (kind === "boll" ? "BOLL" : "DC") + p[kind].period + ({ upper: "上轨", middle: "中轨", lower: "下轨" })[output], kind, output, null, kind, "元");
    p.volume.periods.forEach((n, i) => add("volume:" + i, "均量" + n, "volume", "ma", n, "volume", "股"));
    for (const output of ["dif", "dea", "histogram"]) add("macd:" + output, "MACD " + ({ dif: "DIF", dea: "DEA", histogram: "柱值" })[output], "macd", output, null, "macd", "元");
    for (const output of ["k", "d", "j"]) add("kdj:" + output, "KDJ " + output.toUpperCase(), "kdj", output, null, "kdj");
    for (const kind of ["rsi", "wr", "bias", "rangeReturn"]) p[kind].periods.forEach((n, i) => add(kind + ":" + i, ({ rsi: "RSI", wr: "W&R", bias: "BIAS", rangeReturn: "区间涨幅" })[kind] + n, kind, "value", n, kind, ["bias", "rangeReturn"].includes(kind) ? "%" : ""));
    add("dailyReturn:value", "当日涨跌幅", "dailyReturn", "value", null, "rangeReturn", "%");
    for (const kind of ["cci", "atr", "mfi", "cmf"]) add(kind + ":value", kind.toUpperCase() + p[kind].period, kind, "value", null, kind, kind === "atr" ? "元" : "");
    add("obv:value", "OBV", "obv", "value", null, "obv", "股");
    add("obv:ma", "OBV均线" + p.obv.signal, "obv", "ma", null, "obv", "股");
    for (const output of ["pdi", "mdi", "adx", "adxr"]) add("dmi:" + output, ({ pdi: "+DI", mdi: "−DI", adx: "ADX", adxr: "ADXR" })[output], "dmi", output, null, "dmi", "%");
    for (const kind of ["roc", "mtm", "trix", "psy"]) for (const output of ["value", "signal"]) add(kind + ":" + output, kind.toUpperCase() + (output === "signal" ? "信号线" : p[kind].period), kind, output, null, kind, kind === "mtm" ? "元" : "%");
    return result;
  }
  function usedKeys(strategy) {
    return [...new Set([...strategy.entry.conditions, ...strategy.exit.conditions].flatMap(row => [row.left, row.right.series].filter(Boolean)))];
  }
  function collectSeries(bars, strategy, period) {
    const descriptors = new Map(catalog(strategy, period).map(row => [row.key, row]));
    const p = parameters.resolveParameters(strategy.parameters, period), closes = bars.map(bar => bar.c), volumes = bars.map(bar => bar.v), cache = new Map(), result = {};
    const memo = (key, create) => { if (!cache.has(key)) cache.set(key, create()); return cache.get(key); };
    for (const key of usedKeys(strategy)) {
      const row = descriptors.get(key);
      if (!row) throw new Error("策略条件中的指标已不存在，请重新选择：" + key);
      const { kind, output, lookback: n } = row;
      if (kind === "price") result[key] = bars.map(bar => bar[output]);
      else if (["sma", "ema", "wma", "hma", "dema", "tema", "regression"].includes(kind)) result[key] = memo(kind + n, () => indicators[kind](closes, n));
      else if (kind === "volume") result[key] = output === "value" ? volumes : memo("volume" + n, () => indicators.sma(volumes, n));
      else if (kind === "vwma") result[key] = memo(kind + n, () => indicators.vwma(bars, n));
      else if (["highest", "lowest"].includes(kind)) result[key] = memo("channel" + n, () => indicators.donchian(bars, n))[kind === "highest" ? "upper" : "lower"];
      else if (kind === "bbi") result[key] = memo(kind, () => indicators.bbi(closes, p.bbi.periods));
      else if (kind === "boll") result[key] = memo(kind, () => indicators.boll(closes, p.boll.period))[output];
      else if (kind === "donchian") result[key] = memo(kind, () => indicators.donchian(bars, p.donchian.period))[output];
      else if (kind === "macd") result[key] = memo(kind, () => indicators.macd(closes, p.macd.fast, p.macd.slow, p.macd.signal))[output];
      else if (kind === "kdj") result[key] = memo(kind, () => indicators.kdj(bars, p.kdj.period, p.kdj.k, p.kdj.d))[output];
      else if (["rsi", "wr", "bias", "rangeReturn"].includes(kind)) result[key] = memo(kind + n, () => kind === "wr" ? indicators.williams(bars, n) : indicators[{ rsi: "rsi", bias: "bias", rangeReturn: "roc" }[kind]](closes, n));
      else if (kind === "dailyReturn") result[key] = bars.map(bar => Number.isFinite(bar.previousClose) && bar.previousClose > 0 ? (bar.c / bar.previousClose - 1) * 100 : null);
      else if (["cci", "atr", "mfi", "cmf"].includes(kind)) result[key] = memo(kind, () => indicators[kind](bars, p[kind].period));
      else if (kind === "obv") { const raw = memo("obv", () => indicators.obv(bars)); result[key] = output === "value" ? raw : memo("obvMa", () => indicators.sma(raw, p.obv.signal)); }
      else if (kind === "dmi") result[key] = memo(kind, () => indicators.dmi(bars, p.dmi.period))[output];
      else if (kind === "trix") result[key] = memo(kind, () => indicators.trix(closes, p.trix.period, p.trix.signal))[output === "value" ? "trix" : "signal"];
      else { const raw = memo(kind, () => indicators[kind](closes, p[kind].period)); result[key] = output === "value" ? raw : memo(kind + "signal", () => indicators.sma(raw, p[kind].signal)); }
    }
    return result;
  }
  function adjacent(bars, i, period) {
    if (i < 1) return false;
    if (["day", "week", "month"].includes(period)) return true;
    const slots = [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, j) => start + (j + 1) * Number(period)));
    const minute = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const previous = slots.indexOf(minute(bars[i - 1].time)), current = slots.indexOf(minute(bars[i].time));
    return bars[i - 1].date === bars[i].date ? previous >= 0 && current === previous + 1 : previous === slots.length - 1 && current === 0;
  }
  function evaluate(side, series, bars, i, period) {
    if (!side.conditions.length) return { ready: true, value: false };
    const values = side.conditions.map(row => {
      const a = series[row.left][i], b = row.right.series ? series[row.right.series][i] : row.right.value;
      if (!Number.isFinite(a) || !Number.isFinite(b)) return { ready: false, value: false };
      if (row.operator.startsWith("cross")) {
        const pa = series[row.left][i - 1], pb = row.right.series ? series[row.right.series][i - 1] : row.right.value;
        if (!adjacent(bars, i, period) || !Number.isFinite(pa) || !Number.isFinite(pb)) return { ready: false, value: false };
        return { ready: true, value: row.operator === "crossUp" ? pa <= pb && a > b : pa >= pb && a < b };
      }
      return { ready: true, value: ({ gt: () => a > b, lt: () => a < b, gte: () => a >= b, lte: () => a <= b })[row.operator]() };
    });
    return side.mode === "all" ? { ready: values.every(row => row.ready), value: values.every(row => row.ready && row.value) }
      : { ready: values.some(row => row.ready), value: values.some(row => row.ready && row.value) };
  }
  function volumeStates(bars, rawRisk, period) {
    const risk = { ...volumeDefaults(), ...rawRisk }, convert = n => Math.max(1, Math.round(n * parameters.ratios[period]));
    const meanPeriod = convert(risk.volumePeriod), recordPeriod = convert(risk.volumeRecordPeriod), averages = indicators.sma(bars.map(bar => bar.v), meanPeriod);
    const highest = [], lowest = []; let highHead = 0, lowHead = 0;
    return bars.map((bar, i) => {
      while (highHead < highest.length && highest[highHead] < i - recordPeriod) highHead++;
      while (lowHead < lowest.length && lowest[lowHead] < i - recordPeriod) lowHead++;
      const average = averages[i - 1] ?? null, ratio = Number.isFinite(average) && average > 0 ? bar.v / average : null;
      const high = i >= recordPeriod ? bars[highest[highHead]].v : null, low = i >= recordPeriod ? bars[lowest[lowHead]].v : null;
      const bear = bar.c < bar.o, bull = bar.c > bar.o, expanded = ratio !== null && ratio >= risk.volumeMultiplier, shrunk = ratio !== null && ratio <= risk.shrinkMultiplier;
      const matched = { volumeBear: expanded && bear, volumeBull: expanded && bull, volumeHigh: high !== null && bar.v > high, volumeLow: low !== null && bar.v < low, shrinkBear: shrunk && bear, shrinkBull: shrunk && bull };
      while (highest.length > highHead && bars[highest.at(-1)].v <= bar.v) highest.pop();
      while (lowest.length > lowHead && bars[lowest.at(-1)].v >= bar.v) lowest.pop();
      highest.push(i); lowest.push(i);
      return { average, ratio, high, low, meanPeriod, recordPeriod, events: Object.keys(matched).filter(key => matched[key]) };
    });
  }
  function volumeExit(events, state, eligible) {
    if (!eligible || !events.types.length) return [];
    const matches = events.types.filter(type => state.events.includes(type));
    return (events.mode === "all" ? matches.length === events.types.length : matches.length > 0) ? matches : [];
  }
  function* simulate({ bars, strategy: rawStrategy, period = "day", start, end }) {
    const strategy = normalizeStrategy(rawStrategy);
    if (!Object.hasOwn(parameters.ratios, period) || !Array.isArray(bars) || !bars.length) throw new Error("当前没有可回测行情。");
    let previous = "";
    bars.forEach(bar => {
      const stamp = bar.date + " " + bar.time;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date) || !/^\d{2}:\d{2}$/.test(bar.time) || stamp <= previous
        || ![bar.o, bar.h, bar.l, bar.c].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(bar.v) || bar.v < 0
        || bar.h < Math.max(bar.o, bar.c, bar.l) || bar.l > Math.min(bar.o, bar.c)) throw new Error("行情顺序或价格无效，无法回测。");
      previous = stamp;
    });
    start = start || bars[0].date; end = end || bars.at(-1).date;
    const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
    if (!validDate(start) || !validDate(end) || start > end || start < bars[0].date || end > bars.at(-1).date) throw new Error("回测日期须在已载入行情范围内，开始日期不得晚于结束日期。");
    const indices = bars.map((bar, i) => bar.date >= start && bar.date <= end ? i : -1).filter(i => i >= 0);
    if (!indices.length) throw new Error("所选日期内没有实际K线。");
    const series = collectSeries(bars, strategy, period), fee = strategy.costs.fee / 100, slip = strategy.costs.slippage / 100;
    const volume = strategy.risk.takeEvents.types.length || strategy.risk.stopEvents.types.length ? volumeStates(bars, strategy.risk, period) : null;
    const trades = [], signals = [], curve = [], initial = strategy.capital;
    let cash = initial, holding = null, pending = null, peak = initial, drawdown = 0, unavailable = 0;
    const first = bars[indices[0]], benchmarkUnits = initial / (first.o * (1 + slip) * (1 + fee));
    for (const [step, i] of indices.entries()) {
      const bar = bars[i];
      if (pending) {
        const signal = pending;
        signal.status = "executed"; signal.executionIndex = i;
        if (signal.type === "buy") {
          const budget = cash * strategy.position / 100, price = bar.o * (1 + slip), units = budget / (price * (1 + fee));
          cash -= budget;
          holding = { id: trades.length + 1, status: "open", buyIndex: i, buySignalIndex: signal.index, buyDate: bar.date, buyTime: bar.time,
            buyPrice: price, buyFee: units * price * fee, units, budget, sellIndex: null, sellPrice: null, sellFee: null, reason: "", holdBars: 1, netProfit: 0, returnPct: 0 };
          trades.push(holding); signal.tradeId = holding.id;
        } else {
          const price = bar.o * (1 - slip), sellFee = holding.units * price * fee, proceeds = holding.units * price - sellFee;
          cash += proceeds;
          Object.assign(holding, { status: "closed", sellIndex: i, sellSignalIndex: signal.index, sellDate: bar.date, sellTime: bar.time, sellPrice: price, sellFee,
            netProfit: proceeds - holding.budget, returnPct: (proceeds / holding.budget - 1) * 100, holdBars: i - holding.buyIndex + 1, reason: signal.reasons.join("、") });
          signal.tradeId = holding.id; holding = null;
        }
        pending = null;
      }
      const equity = cash + (holding ? holding.units * bar.c : 0);
      peak = Math.max(peak, equity); drawdown = Math.max(drawdown, (1 - equity / peak) * 100);
      if (holding) Object.assign(holding, { holdBars: i - holding.buyIndex + 1, netProfit: holding.units * bar.c - holding.budget, returnPct: (holding.units * bar.c / holding.budget - 1) * 100 });
      curve.push({ index: i, date: bar.date, time: bar.time, equity, benchmark: benchmarkUnits * bar.c, position: holding ? holding.units * bar.c / equity * 100 : 0 });
      const buy = evaluate(strategy.entry, series, bars, i, period), sell = evaluate(strategy.exit, series, bars, i, period), reasons = [];
      if (!buy.ready) unavailable++;
      if (holding) {
        if (sell.value) reasons.push("卖出条件");
        const priceReturn = (bar.c / holding.buyPrice - 1) * 100;
        for (const [side, field, eligible, reached] of [["stopEvents", "stopLoss", holding.netProfit < 0, priceReturn <= -(strategy.risk.stopLoss ?? Infinity)], ["takeEvents", "takeProfit", holding.netProfit > 0, priceReturn >= (strategy.risk.takeProfit ?? Infinity)]]) {
          const events = strategy.risk[side], matched = volume ? volumeExit(events, volume[i], eligible) : [], threshold = strategy.risk[field] !== null && reached;
          const triggered = strategy.risk.eventRelation === "all" && events.types.length ? threshold && matched.length > 0 : threshold || matched.length > 0;
          if (triggered) {
            if (threshold) reasons.push(field === "stopLoss" ? "止损" : "止盈");
            if (matched.length) reasons.push((field === "stopLoss" ? "量价止损：" : "量价止盈：") + matched.map(type => volumeEventNames[type]).join("、"));
          }
        }
        if (strategy.risk.maxBars !== null && holding.holdBars >= strategy.risk.maxBars) reasons.push("持有到期");
      }
      const type = holding ? reasons.length ? "sell" : null : buy.value && !sell.value ? "buy" : null;
      if (type) { pending = { type, index: i, date: bar.date, time: bar.time, status: "pending", executionIndex: null, tradeId: null, reasons: type === "buy" ? ["买入条件"] : reasons }; signals.push(pending); }
      if (step % 256 === 0) yield { processed: step + 1, total: indices.length };
    }
    const closed = trades.filter(row => row.status === "closed"), last = curve.at(-1);
    return { version: 1, strategy, period, start, end, observedStart: first.date + " " + first.time, observedEnd: bars[indices.at(-1)].date + " " + bars[indices.at(-1)].time,
      signals, trades, curve, series, volumeStates: volume, seriesLabels: Object.fromEntries(catalog(strategy, period).filter(row => Object.hasOwn(series, row.key)).map(row => [row.key, row.label])),
      summary: { totalReturn: (last.equity / initial - 1) * 100, benchmarkReturn: (last.benchmark / initial - 1) * 100, maxDrawdown: drawdown,
        closedTrades: closed.length, winRate: closed.length ? closed.filter(row => row.netProfit > 0).length / closed.length * 100 : null,
        equity: last.equity, position: last.position, floatingProfit: holding?.netProfit || 0, unavailable, pendingSignals: pending ? 1 : 0 } };
  }
  function runBacktest(input) {
    const iterator = simulate(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  const searchObjectives = { balanced: "收益与回撤均衡", return: "总收益最高", drawdown: "最大回撤最低" };
  const searchDefaults = () => ({ objective: "balanced", depth: "tune", minimumTrades: 3, validationPercent: 30, maximumDrawdown: null });
  function normalizeSearch(value = {}) {
    const result = { ...searchDefaults(), ...value };
    if (!Object.hasOwn(searchObjectives, result.objective) || !["quick", "tune"].includes(result.depth)) throw new Error("策略搜索目标或范围无效。");
    if (!Number.isInteger(result.minimumTrades) || result.minimumTrades < 1 || result.minimumTrades > 1000) throw new Error("最少平仓次数须为1—1000的整数。");
    if (![20, 30, 40].includes(result.validationPercent)) throw new Error("验证行情比例须为20%、30%或40%。");
    if (result.maximumDrawdown !== null && (!Number.isFinite(result.maximumDrawdown) || result.maximumDrawdown <= 0 || result.maximumDrawdown > 100)) throw new Error("最大回撤上限须大于0且不超过100%。");
    return result;
  }
  function searchCandidates(rawStrategy, saved = [], rawOptions = {}, period = "day", deduplicate = true) {
    const base = normalizeStrategy(rawStrategy), options = normalizeSearch(rawOptions);
    if (!Array.isArray(saved) || saved.length > 100) throw new Error("搜索最多支持100个已保存策略。");
    const sources = [{ label: "当前策略", strategy: base }, ...Object.keys(templateNames).map(kind => ({ label: "模板", strategy: template(kind) })),
      ...saved.map(strategy => ({ label: "已保存", strategy: normalizeStrategy(strategy) }))];
    const candidates = [], signatures = new Set();
    for (const source of sources) {
      const groups = [...new Set(catalog(source.strategy, period).filter(row => usedKeys(source.strategy).includes(row.key)).map(row => row.group).filter(Boolean))];
      for (const factor of options.depth === "tune" ? [1, .75, 1.25] : [1]) {
        let strategy = clone(source.strategy);
        Object.assign(strategy, { capital: base.capital, position: base.position, costs: clone(base.costs), risk: clone(base.risk) });
        if (factor !== 1) {
          for (const group of groups) {
            const override = strategy.parameters.periodOverrides[period]?.[group];
            const values = override || strategy.parameters.dailyParameters[group];
            for (const [key, info] of Object.entries(parameters.definitions[group].fields)) {
              const scale = n => Math.max(info.minimum, Math.min(override ? 12000 : 250, Math.round(n * factor)));
              values[key] = Array.isArray(values[key]) ? values[key].map(scale) : scale(values[key]);
            }
          }
        }
        try {
          strategy = normalizeStrategy(strategy);
          const available = new Set(catalog(strategy, period).map(row => row.key));
          if (usedKeys(strategy).some(key => !available.has(key))) { if (factor === 1) throw new Error("策略条件中的指标已不存在，请重新选择。"); continue; }
        } catch (error) { if (factor === 1) throw error; continue; }
        const resolved = parameters.resolveParameters(strategy.parameters, period);
        const signature = JSON.stringify([strategy.entry, strategy.exit, groups.map(group => [group, resolved[group]])]);
        if (deduplicate && signatures.has(signature)) continue;
        signatures.add(signature);
        candidates.push({ id: "candidate-" + candidates.length, source: source.label, name: strategy.name, variant: factor === 1 ? "原参数" : "周期×" + factor,
          parameterSummary: groups.map(group => parameters.definitions[group].label.split(" ")[0] + " " + parameters.summary(group, resolved[group])).join("；") || "价格条件", strategy });
      }
    }
    return candidates;
  }
  function searchScore(summary, objective) {
    return objective === "drawdown" ? -summary.maxDrawdown : summary.totalReturn - (objective === "balanced" ? summary.maxDrawdown : 0);
  }
  function* searchStrategies({ bars, strategy, saved = [], period = "day", start, end, options: rawOptions }) {
    const options = normalizeSearch(rawOptions), candidates = searchCandidates(strategy, saved, options, period);
    // Validate the complete input before splitting; training computations never see the validation suffix.
    const probe = simulate({ bars, strategy, period, start, end }); probe.next();
    start = start || bars[0].date; end = end || bars.at(-1).date;
    const dates = [...new Set(bars.filter(bar => bar.date >= start && bar.date <= end).map(bar => bar.date))];
    if (dates.length < 10) throw new Error("寻找最优策略至少需要10个已观察交易日期，请扩大回测范围。");
    const split = Math.floor(dates.length * (100 - options.validationPercent) / 100);
    const training = { start: dates[0], end: dates[split - 1] }, validation = { start: dates[split], end: dates.at(-1) };
    const trainingBars = bars.filter(bar => bar.date <= training.end), validationBars = bars.filter(bar => bar.date <= validation.end);
    training.bars = trainingBars.filter(bar => bar.date >= training.start).length;
    validation.bars = validationBars.filter(bar => bar.date >= validation.start).length;
    const ranked = [], excluded = { trades: 0, drawdown: 0 }; let baseline = null;
    function* evaluateCandidate(candidate, observedBars, range, processed, total, stage) {
      const iterator = simulate({ bars: observedBars, strategy: candidate.strategy, period, start: range.start, end: range.end }); let step;
      do {
        step = iterator.next();
        if (!step.done) yield { processed, total, stage, candidate: candidate.name, bars: step.value.processed, totalBars: step.value.total };
      } while (!step.done);
      return step.value.summary;
    }
    for (const [i, candidate] of candidates.entries()) {
      const train = yield* evaluateCandidate(candidate, trainingBars, training, i, candidates.length, "训练");
      const row = { ...candidate, train, score: searchScore(train, options.objective), validation: null };
      if (i === 0) baseline = row;
      if (train.closedTrades < options.minimumTrades) excluded.trades++;
      else if (options.maximumDrawdown !== null && train.maxDrawdown > options.maximumDrawdown) excluded.drawdown++;
      else ranked.push(row);
      yield { processed: i + 1, total: candidates.length, stage: "训练", candidate: candidate.name };
    }
    ranked.sort((a, b) => b.score - a.score || b.train.totalReturn - a.train.totalReturn || a.train.maxDrawdown - b.train.maxDrawdown || a.id.localeCompare(b.id));
    const rows = ranked.slice(0, 20), validationRows = rows.includes(baseline) ? rows : [...rows, baseline];
    for (const [i, row] of validationRows.entries()) {
      row.validation = yield* evaluateCandidate(row, validationBars, validation, i, validationRows.length, "验证");
      yield { processed: i + 1, total: validationRows.length, stage: "验证", candidate: row.name };
    }
    return { version: 1, options, period, start, end, training, validation, tested: candidates.length, eligible: ranked.length, excluded, rows, baseline };
  }
  function runSearch(input) {
    const iterator = searchStrategies(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  function* batchStrategies({ bars, strategy, saved = [], period = "day", start, end, objective = "balanced" }) {
    const options = normalizeSearch({ objective, depth: "quick" }), candidates = searchCandidates(strategy, saved, options, period, false), rows = [];
    for (const [i, candidate] of candidates.entries()) {
      const iterator = simulate({ bars, strategy: candidate.strategy, period, start, end }); let step;
      do {
        step = iterator.next();
        if (!step.done) yield { processed: i, total: candidates.length, stage: "批量回测", candidate: candidate.name, bars: step.value.processed, totalBars: step.value.total };
      } while (!step.done);
      rows.push({ ...candidate, result: step.value, full: step.value.summary, score: searchScore(step.value.summary, objective) });
      yield { processed: i + 1, total: candidates.length, stage: "批量回测", candidate: candidate.name };
    }
    const baseline = rows[0];
    rows.sort((a, b) => b.score - a.score || b.full.totalReturn - a.full.totalReturn || a.full.maxDrawdown - b.full.maxDrawdown || a.id.localeCompare(b.id));
    return { version: 1, kind: "batch", options, period, start: start || bars[0].date, end: end || bars.at(-1).date, tested: candidates.length, rows, baseline };
  }
  function runBatch(input) {
    const iterator = batchStrategies(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  function* compareStrategies({ bars, candidates, period = "day", start, end }) {
    if (!Array.isArray(candidates) || candidates.length < 2) throw new Error("请选择至少2个策略进行对比。");
    const ids = new Set();
    const selected = candidates.map(candidate => {
      if (!candidate || typeof candidate.id !== "string" || !candidate.id || ids.has(candidate.id)
        || typeof candidate.label !== "string" || !candidate.label.trim() || candidate.label.length > 120) throw new Error("对比策略名称或编号无效。");
      ids.add(candidate.id);
      return { id: candidate.id, label: candidate.label, strategy: normalizeStrategy(candidate.strategy) };
    });
    const rows = [];
    for (const [i, candidate] of selected.entries()) {
      const iterator = simulate({ bars, strategy: candidate.strategy, period, start, end }); let step;
      do {
        step = iterator.next();
        if (!step.done) yield { processed: i, total: selected.length, stage: "对比回测", candidate: candidate.label, bars: step.value.processed, totalBars: step.value.total };
      } while (!step.done);
      rows.push({ id: candidate.id, label: candidate.label, result: step.value });
      yield { processed: i + 1, total: selected.length, stage: "对比回测", candidate: candidate.label };
    }
    return { version: 1, period, start: rows[0].result.start, end: rows[0].result.end, rows };
  }
  function runComparison(input) {
    const iterator = compareStrategies(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  const api = { operators, templateNames, templateGroups, templateDescriptions, volumeEventNames, volumeDefaults, volumeStates, volumeExit, template, normalizeStrategy, catalog, usedKeys, collectSeries, adjacent, evaluate, simulate, runBacktest,
    searchObjectives, searchDefaults, normalizeSearch, searchCandidates, searchScore, searchStrategies, runSearch, batchStrategies, runBatch, compareStrategies, runComparison };
  globalThis.KlineTradingEngine = api;
  if (typeof module !== "undefined") module.exports = api;
})();
