/* Causal, fractional-unit research simulation. No orders leave this module. */
(() => {
  "use strict";
  const indicators = typeof module !== "undefined" ? require("./chart-indicators.js") : globalThis.KlineIndicators;
  const parameters = typeof module !== "undefined" ? require("./indicator-parameters.js") : globalThis.KlineIndicatorParameters;
  const clone = value => JSON.parse(JSON.stringify(value));
  const operators = { gt: "大于", lt: "小于", gte: "大于等于", lte: "小于等于", crossUp: "上穿", crossDown: "下穿" };
  const templateNames = { ma: "均线交叉", macd: "MACD交叉", rsi: "RSI反转", breakout: "区间突破", ema: "EMA趋势", tripleMa: "三均线趋势", gmma: "顾比趋势", bbi: "BBI多空", regression: "双回归趋势", vwma: "VWMA量价趋势",
    bollBreak: "布林突破", bollReversion: "布林回归", rsiMulti: "多周期RSI", kdj: "KDJ低位交叉", dmi: "DMI趋势", cci: "CCI动量", wr: "W&R反转", roc: "ROC动量", trix: "TRIX交叉", obv: "OBV量价确认", cmf: "CMF资金趋势", mfi: "MFI反转", psy: "PSY多空", volumeBreak: "放量突破",
    trendPullback: "趋势回踩", ma60UpMa5Pullback10: "MA60向上·5日回踩10日", rsiBollReversion: "RSI＋布林反转", biasReversion: "乖离率回归", extremaStall: "高低点停滞反转", rangeMomentum: "多周期动量", volumePullback: "缩量回踩后放量", squeezeBreak: "布林收窄突破",
    supertrend: "Supertrend趋势", chandelierBreak: "突破＋ATR吊灯线退出", indexResonance: "大盘／行业共振", timeframeResonance: "多周期趋势共振" };
  const templateGroups = { "均线与趋势": ["ma", "ema", "tripleMa", "gmma", "bbi", "regression", "vwma"], "突破与通道": ["breakout", "bollBreak", "volumeBreak"],
    "交叉与动量": ["macd", "dmi", "cci", "roc", "trix", "psy", "rangeMomentum"], "反转与摆动": ["rsi", "rsiMulti", "bollReversion", "kdj", "wr", "mfi", "rsiBollReversion", "biasReversion", "extremaStall"], "量价与资金": ["obv", "cmf", "volumePullback"],
    "波动与退出": ["supertrend", "chandelierBreak"], "市场与周期": ["indexResonance", "timeframeResonance"] };
  templateGroups["均线与趋势"].push("trendPullback", "ma60UpMa5Pullback10"); templateGroups["突破与通道"].push("squeezeBreak");
  const templateDescriptions = {
    ma: "MA20上穿MA60买入，下穿卖出。", ema: "EMA20上穿EMA60买入，下穿卖出。", tripleMa: "MA5上穿MA20且MA20高于MA60买入；MA5下穿MA20卖出。",
    gmma: "EMA15上穿EMA30且EMA3高于EMA60买入；EMA15下穿EMA30卖出。", bbi: "所选价格上穿BBI买入，下穿卖出。", regression: "20根回归线在价格确认下上穿60根回归线买入，下穿卖出。",
    vwma: "VWMA20上穿VWMA60买入，下穿卖出。", macd: "DIF上穿DEA买入，下穿卖出。", rsi: "RSI14上穿30买入，下穿70卖出。", breakout: "所选价格突破此前20根最高价买入，跌破此前10根最低价卖出。",
    bollBreak: "所选价格高于BOLL20上轨买入，低于中轨卖出。", bollReversion: "所选价格上穿BOLL20下轨买入，达到中轨卖出。", rsiMulti: "RSI6上穿RSI12且RSI12高于RSI24买入；RSI6下穿RSI12卖出。",
    kdj: "K在30以下上穿D买入，K下穿D卖出。", dmi: "+DI上穿−DI且ADX大于20买入；+DI下穿−DI卖出。", cci: "CCI20上穿100买入，下穿0卖出。", wr: "W&R14上穿−80买入，下穿−20卖出。",
    roc: "ROC12上穿其MA6信号线买入，下穿卖出。", trix: "TRIX12上穿EMA9信号线买入，下穿卖出。", obv: "OBV上穿MA30且所选价格高于MA20买入；OBV下穿MA30卖出。",
    cmf: "CMF20上穿0且所选价格高于MA20买入；CMF20下穿0卖出。", mfi: "MFI14上穿20买入，下穿80卖出。", psy: "PSY12上穿50买入，下穿50卖出。",
    volumeBreak: "所选价格突破此前20根最高价且成交量高于20根均量买入；跌破此前10根最低价卖出。",
    trendPullback: "MA20高于MA60，所选价格上穿MA20买入，下穿卖出。", ma60UpMa5Pullback10: "60日均线向上，5日均线从上方回踩贴近10日均线买入；5日均线下穿10日均线卖出。", rsiBollReversion: "所选价格上穿布林下轨且RSI14低于40买入；达到中轨或RSI达到70卖出。",
    biasReversion: "BIAS24上穿−6%买入，回到0%卖出。", rangeMomentum: "5日涨幅上穿0，且20、30日涨幅为正买入；短期下穿0或中长期转负卖出。",
    extremaStall: "此前20日区间新低后，3日不创新低，且较早高点到低点跌幅至少10%、所选价格从低点反弹至少5%买入。成交当根计数0，之后5日不创新高卖出，创新高归零；每轮反弹只买一次，卖出后等待新低。",
    volumePullback: "上升趋势中缩量回踩MA20，5日内放量上穿确认；下穿MA20卖出。", squeezeBreak: "布林带宽接近此前120日最低值，10日内放量上穿上轨；跌破中轨卖出。",
    supertrend: "ATR10×3的Supertrend方向由下转上买入，由上转下卖出。", chandelierBreak: "突破此前20日最高价买入；跌破最近22日最高价−3×ATR14卖出。吊灯线属于卖出条件。",
    indexResonance: "所选价格上穿MA20，且对应大盘与行业日线EMA20高于EMA60；价格下穿或任一参考趋势转弱卖出。",
    timeframeResonance: "所选价格上穿MA20，且高一级已完成周期EMA快线高于慢线；价格下穿或参考趋势转弱卖出。分钟→日，日→周，周→月，月线不支持。"
  };
  const volumeEventNames = { volumeBear: "放量阴线", volumeBull: "放量阳线", volumeHigh: "天量 · 量能新高", volumeLow: "地量 · 量能新低", shrinkBear: "缩量阴线", shrinkBull: "缩量阳线" };
  const volumeDefaults = () => ({ volumePeriod: 20, volumeRecordPeriod: 60, volumeMultiplier: 2, shrinkMultiplier: .5, eventRelation: "any",
    takeEvents: { mode: "any", types: [] }, stopEvents: { mode: "any", types: [] } });
  const condition = (left, operator, right) => ({ left, operator, right: typeof right === "string" ? { series: right } : { value: right } });
  function template(kind = "ma") {
    if (!Object.hasOwn(templateNames, kind)) throw new Error("策略模板不存在。");
    const dailyParameters = parameters.defaults();
    dailyParameters.ma.periods = ["breakout", "volumeBreak"].includes(kind) ? [10, 20] : kind === "tripleMa" ? [5, 20, 60] : kind === "ma60UpMa5Pullback10" ? [5, 10, 60] : [20, 60];
    dailyParameters.rsi.periods = [14];
    if (kind === "rsiMulti") dailyParameters.rsi.periods = [6, 12, 24];
    if (kind === "wr") dailyParameters.wr.periods = [14];
    if (kind === "vwma") dailyParameters.vwma.periods = [20, 60];
    if (kind === "volumeBreak") dailyParameters.volume.periods = [20];
    const pairs = {
      ma: [condition("sma:0", "crossUp", "sma:1"), condition("sma:0", "crossDown", "sma:1")],
      macd: [condition("macd:dif", "crossUp", "macd:dea"), condition("macd:dif", "crossDown", "macd:dea")],
      rsi: [condition("rsi:0", "crossUp", 30), condition("rsi:0", "crossDown", 70)],
      breakout: [condition("price:selected", "gt", "highest:1"), condition("price:selected", "lt", "lowest:0")],
      ema: [condition("ema:0", "crossUp", "ema:1"), condition("ema:0", "crossDown", "ema:1")],
      tripleMa: [[condition("sma:0", "crossUp", "sma:1"), condition("sma:1", "gt", "sma:2")], condition("sma:0", "crossDown", "sma:1")],
      gmma: [[condition("gmma:short5", "crossUp", "gmma:long0"), condition("gmma:short0", "gt", "gmma:long5")], condition("gmma:short5", "crossDown", "gmma:long0")],
      bbi: [condition("price:selected", "crossUp", "bbi:value"), condition("price:selected", "crossDown", "bbi:value")],
      regression: [[condition("regression:0", "crossUp", "regression:1"), condition("price:selected", "gt", "regression:0")], condition("regression:0", "crossDown", "regression:1")],
      vwma: [condition("vwma:0", "crossUp", "vwma:1"), condition("vwma:0", "crossDown", "vwma:1")],
      bollBreak: [condition("price:selected", "gt", "boll:upper"), condition("price:selected", "lt", "boll:middle")],
      bollReversion: [condition("price:selected", "crossUp", "boll:lower"), condition("price:selected", "gte", "boll:middle")],
      rsiMulti: [[condition("rsi:0", "crossUp", "rsi:1"), condition("rsi:1", "gt", "rsi:2")], condition("rsi:0", "crossDown", "rsi:1")],
      kdj: [[condition("kdj:k", "crossUp", "kdj:d"), condition("kdj:k", "lt", 30)], condition("kdj:k", "crossDown", "kdj:d")],
      dmi: [[condition("dmi:pdi", "crossUp", "dmi:mdi"), condition("dmi:adx", "gt", 20)], condition("dmi:pdi", "crossDown", "dmi:mdi")],
      cci: [condition("cci:value", "crossUp", 100), condition("cci:value", "crossDown", 0)],
      wr: [condition("wr:0", "crossUp", -80), condition("wr:0", "crossDown", -20)],
      roc: [condition("roc:value", "crossUp", "roc:signal"), condition("roc:value", "crossDown", "roc:signal")],
      trix: [condition("trix:value", "crossUp", "trix:signal"), condition("trix:value", "crossDown", "trix:signal")],
      obv: [[condition("obv:value", "crossUp", "obv:ma"), condition("price:selected", "gt", "sma:0")], condition("obv:value", "crossDown", "obv:ma")],
      cmf: [[condition("cmf:value", "crossUp", 0), condition("price:selected", "gt", "sma:0")], condition("cmf:value", "crossDown", 0)],
      mfi: [condition("mfi:value", "crossUp", 20), condition("mfi:value", "crossDown", 80)],
      psy: [condition("psy:value", "crossUp", 50), condition("psy:value", "crossDown", 50)],
      volumeBreak: [[condition("price:selected", "gt", "highest:1"), condition("volume:value", "gt", "volume:0")], condition("price:selected", "lt", "lowest:0")],
      trendPullback: [[condition("sma:0", "gt", "sma:1"), condition("price:selected", "crossUp", "sma:0")], condition("price:selected", "crossDown", "sma:0")],
      ma60UpMa5Pullback10: [condition("maPullback:entry", "gt", .5), condition("sma:0", "crossDown", "sma:1")],
      rsiBollReversion: [[condition("price:selected", "crossUp", "boll:lower"), condition("rsi:0", "lt", 40)], [condition("price:selected", "gte", "boll:middle"), condition("rsi:0", "gte", 70)]],
      biasReversion: [condition("bias:2", "crossUp", -6), condition("bias:2", "gte", 0)],
      extremaStall: [condition("stall:buy", "gt", .5), condition("stall:sell", "gt", .5)],
      rangeMomentum: [[condition("rangeReturn:0", "crossUp", 0), condition("rangeReturn:2", "gt", 0), condition("rangeReturn:3", "gt", 0)], [condition("rangeReturn:0", "crossDown", 0), condition("rangeReturn:2", "lt", 0), condition("rangeReturn:3", "lt", 0)]],
      volumePullback: [condition("pullback:entry", "gt", .5), condition("price:selected", "crossDown", "sma:0")],
      squeezeBreak: [condition("squeeze:entry", "gt", .5), condition("price:selected", "lt", "boll:middle")],
      supertrend: [condition("supertrend:direction", "crossUp", 0), condition("supertrend:direction", "crossDown", 0)],
      chandelierBreak: [condition("price:selected", "gt", "highest:0"), condition("price:selected", "lt", "chandelier:line")],
      indexResonance: [[condition("price:selected", "crossUp", "sma:0"), condition("market:fast", "gt", "market:slow"), condition("industry:fast", "gt", "industry:slow")], [condition("price:selected", "crossDown", "sma:0"), condition("market:fast", "lt", "market:slow"), condition("industry:fast", "lt", "industry:slow")]],
      timeframeResonance: [[condition("price:selected", "crossUp", "sma:0"), condition("higher:fast", "gt", "higher:slow")], [condition("price:selected", "crossDown", "sma:0"), condition("higher:fast", "lt", "higher:slow")]]
    };
    return { version: 1, name: templateNames[kind], parameters: { dailyParameters, periodOverrides: {}, priceSources: parameters.defaultPriceSources() },
      entry: { mode: "all", conditions: [pairs[kind][0]].flat() }, exit: { mode: ["rsiBollReversion", "rangeMomentum", "indexResonance", "timeframeResonance"].includes(kind) ? "any" : "all", conditions: [pairs[kind][1]].flat() },
      capital: 100000, position: 10, costs: { fee: .03, slippage: .05 }, risk: { stopLoss: null, takeProfit: null, maxBars: null, ...volumeDefaults() } };
  }
  function normalizeStrategy(value, riskOptimization = null) {
    if (riskOptimization != null && value) {
      const options = normalizeRiskOptimization(riskOptimization), first = riskGrid({ ...options, riskMode: "range" })[0];
      try { return normalizeStrategy(value); } catch { /* Range optimization replaces fixed percentages before validating again. */ }
      value = { ...value, risk: { ...value.risk, ...first } };
      for (const [key, threshold] of [["stopEvents", "stopLoss"], ["takeEvents", "takeProfit"]]) if (first[threshold] === null)
        value.risk[key] = { ...(value.risk[key] || volumeDefaults()[key]), types: [] };
    }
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
    return { version: 1, name: value.name.trim(), parameters: { dailyParameters: parameters.normalizeDaily(value.parameters.dailyParameters), periodOverrides: parameters.normalizeOverrides(value.parameters.periodOverrides), priceSources: parameters.normalizePriceSources(value.parameters.priceSources) },
      entry: side(value.entry, true), exit: side(value.exit, false), capital: number(value.capital, .01, 1e12, "初始资金"), position: number(value.position, .000001, 100, "仓位比例"),
      costs: { fee: number(value.costs?.fee, 0, 99, "模拟费率"), slippage: number(value.costs?.slippage, 0, 99, "模拟滑点") }, risk };
  }
  function reverseStrategy(value) {
    const strategy = normalizeStrategy(value);
    if (!strategy.exit.conditions.length) throw new Error("没有卖出条件，无法进行买卖互换的反向测试。");
    return normalizeStrategy({ ...strategy, entry: strategy.exit, exit: strategy.entry });
  }
  function catalog(rawStrategy, period = "day", basePeriod = period) {
    const strategy = normalizeStrategy(rawStrategy);
    return parameterCatalog(resolveStrategyParameters(strategy.parameters, period, basePeriod), period, basePeriod, strategy.parameters);
  }
  const higherPeriod = period => ({ day: "week", week: "month", month: null })[period] ?? (period === "month" ? null : "day");
  const groupPeriod = (group, period, basePeriod = period) => group === "indexTrend" ? "day" : group === "frameTrend" ? higherPeriod(basePeriod) : period;
  function resolveStrategyParameters(settings, period, basePeriod = period) {
    const result = parameters.resolveParameters(settings, period);
    for (const group of ["indexTrend", "frameTrend"]) result[group] = parameters.resolveParameters(settings, groupPeriod(group, period, basePeriod) || "day")[group];
    return result;
  }
  function parameterCatalog(p, period = "day", basePeriod = period, settings = {}) {
    const result = [];
    const add = (key, label, kind, output, lookback, group, unit = "") => result.push({ key, label, kind, output, lookback, group, unit });
    for (const [key, label] of [["o", "开盘价"], ["h", "最高价"], ["l", "最低价"], ["c", "收盘价"]]) add("price:" + key, label, "price", key, null, null, "元");
    add("price:selected", "所选价格", "price", "selected", null, null, "元");
    add("volume:value", "成交量", "volume", "value", null, "volume", "股");
    for (const kind of ["sma", "ema", "wma", "hma", "dema", "tema"]) p.ma.periods.forEach((n, i) => add(kind + ":" + i, (kind === "sma" ? "MA" : kind.toUpperCase()) + n, kind, "value", n, "ma", "元"));
    for (const kind of ["highest", "lowest"]) p.ma.periods.forEach((n, i) => add(kind + ":" + i, "此前" + n + "根" + (kind === "highest" ? "最高价" : "最低价"), kind, "value", n, "ma", "元"));
    p.vwma.periods.forEach((n, i) => add("vwma:" + i, "VWMA" + n, "vwma", "value", n, "vwma", "元"));
    for (const side of ["short", "long"]) p.gmma[side].forEach((n, i) => add("gmma:" + side + i, "顾比" + (side === "short" ? "短" : "长") + n, "ema", "value", n, "gmma", "元"));
    const regressions = [p.regression.period, p.regression.period2].map((n, i) => ({ n, role: i ? "price2" : "price" })).sort((a, b) => a.n - b.n);
    regressions.forEach((row, i) => { add("regression:" + i, "回归" + row.n, "regression", "value", row.n, "regression", "元"); result.at(-1).priceRole = row.role; });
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
    add("pullback:entry", "缩量回踩后放量确认（0/1）", "pullback", "entry", null, "pullback");
    add("maPullback:entry", `MA${p.maPullback.trend}向上且MA${p.maPullback.fast}回踩MA${p.maPullback.mid}（0/1）`, "maPullback", "entry", null, "maPullback");
    add("squeeze:entry", "布林收窄后放量突破（0/1）", "squeeze", "entry", null, "squeeze");
    add("stall:buy", `此前${p.stall.lookback}根新低后${p.stall.buyWait}根不创新低，跌幅≥${p.stall.minDrop}%、反弹≥${p.stall.minRebound}%（0/1）`, "stall", "buy", null, "stall");
    add("stall:sell", `${p.stall.sellWait}根不创此前${p.stall.lookback}根新高（0/1；退出从买入成交后计数）`, "stall", "sell", null, "stall");
    add("supertrend:direction", "Supertrend方向（上1／下−1）", "supertrend", "direction", null, "supertrend");
    add("supertrend:line", "Supertrend线", "supertrend", "line", null, "supertrend", "元");
    add("chandelier:line", "ATR吊灯退出线", "chandelier", "line", null, "chandelier", "元");
    for (const [source, label, group] of [["market", "大盘", "indexTrend"], ["industry", "行业", "indexTrend"], ["higher", "高一级", "frameTrend"]]) {
      for (const output of ["fast", "slow"]) add(source + ":" + output, label + " · " + (parameters.periodNames[groupPeriod(group, period, basePeriod)] || "不支持") + " EMA" + p[group][output], source, output, p[group][output], group);
    }
    for (const row of result) {
      row.period = groupPeriod(row.group, period, basePeriod);
      const priceKind = row.kind === "price" ? row.output === "selected" ? "selectedPrice" : null : row.kind === "highest" ? "recordHigh" : row.kind === "lowest" ? "recordLow" : row.group === "gmma" ? "gmma" : ["market", "industry", "higher"].includes(row.kind) ? row.group : row.kind === "dailyReturn" ? "rangeReturn" : row.kind;
      row.priceKind = priceKind;
      row.priceSource = row.kind === "regression" ? parameters.priceNames[parameters.resolvePriceSource(settings, "regression", row.priceRole)] : parameters.priceSummary(settings, priceKind);
      if (row.priceSource) row.label += " · " + row.priceSource;
    }
    return result;
  }
  function usedKeys(strategy) {
    const keys = new Set([...strategy.entry.conditions, ...strategy.exit.conditions].flatMap(row => [row.left, row.right.series].filter(Boolean)));
    if (keys.has("pullback:entry")) { keys.add("sma:0"); keys.add("sma:1"); }
    if (keys.has("squeeze:entry")) { keys.add("boll:upper"); keys.add("boll:middle"); }
    if (keys.has("supertrend:direction") || keys.has("supertrend:line")) { keys.add("supertrend:line"); keys.add("supertrend:direction"); }
    return [...keys];
  }
  function referenceRequirements(strategy) {
    const keys = usedKeys(strategy);
    return ["market", "industry", "higher"].filter(source => keys.some(key => key.startsWith(source + ":"))).map(source => source === "higher" ? "daily" : source);
  }
  function referenceIssue(strategy, period, data) {
    if (usedKeys(strategy).some(key => key.startsWith("higher:")) && !higherPeriod(period === "cycle" ? data?.basePeriod || "day" : period)) return "月线不支持高一级周期共振，请切换周线、日线或分钟线。";
    for (const source of referenceRequirements(strategy)) {
      const value = source === "daily" ? data?.stockDaily : data?.references?.[source];
      if (!value?.bars?.length || value.error) return value?.error || ({ daily: "缺少个股参考日线", market: "缺少对应大盘日线", industry: "未匹配到所属行业日线" })[source];
    }
    return null;
  }
  function availableAt(date, period) {
    if (period === "day") return date + " 15:00";
    const day = new Date(date + "T00:00:00Z");
    if (period === "week") day.setUTCDate(day.getUTCDate() + 7 - (day.getUTCDay() + 6) % 7);
    else { day.setUTCDate(1); day.setUTCMonth(day.getUTCMonth() + 1); }
    return day.toISOString().slice(0, 10) + " 00:00";
  }
  function normalizeReferenceBars(rows) {
    const bars = (rows || []).map(row => Array.isArray(row) ? { date: row[0], time: row[1], o: row[2], h: row[3], l: row[4], c: row[5], v: row[6] } : { ...row });
    if (bars.length) validateMarket({ bars, period: "day" });
    return bars;
  }
  function referenceSeries(bars, source, p, period, prepared, settings) {
    const frame = source === "higher" ? higherPeriod(prepared?.cycleContext?.basePeriod || period) : "day", group = source === "higher" ? "frameTrend" : "indexTrend";
    const data = prepared?.referenceData, cutoff = marketRange(bars, period).end;
    let rows = normalizeReferenceBars(source === "higher" ? data?.stockDaily?.bars : data?.references?.[source]?.bars).filter(row => row.date <= cutoff);
    if (frame !== "day") {
      const buckets = new Map();
      for (const row of rows) { const key = availableAt(row.date, frame); if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push(row); }
      rows = [...buckets.values()].map(group => ({ ...group.at(-1), o: group[0].o, h: Math.max(...group.map(row => row.h)), l: Math.min(...group.map(row => row.l)), v: group.reduce((sum, row) => sum + row.v, 0) }));
    }
    const stamps = rows.map(row => availableAt(row.date, frame));
    const calendar = [...new Set([...(data?.calendar || []), ...(data?.stockDaily?.bars || []).map(row => row.date || row[0]), ...["market", "industry"].flatMap(key => (data?.references?.[key]?.bars || []).map(row => row.date || row[0])), ...bars.filter(row => row.time === "15:00").map(row => row.date)])].filter(date => date <= cutoff).sort();
    const expected = [...new Set(calendar.map(date => availableAt(date, frame)))].sort();
    const values = Object.fromEntries(["fast", "slow"].map(side => [side, indicators.ema(parameters.priceValues(rows, settings, group), p[group][side])]));
    const result = { fast: [], slow: [] }; let cursor = -1, calendarCursor = -1;
    for (const bar of bars) {
      const stamp = bar.cycle?.confirmedAt || bar.date + " " + bar.time;
      while (cursor + 1 < stamps.length && stamps[cursor + 1] <= stamp) cursor++;
      while (calendarCursor + 1 < expected.length && expected[calendarCursor + 1] <= stamp) calendarCursor++;
      for (const side of ["fast", "slow"]) result[side].push(cursor >= 0 && stamps[cursor] === expected[calendarCursor] ? values[side][cursor] : null);
    }
    return result;
  }
  function setupSeries(bars, p, kind, period, adjacency, memo, settings) {
    const originalBars = bars;
    bars = parameters.priceBars(bars, settings, kind);
    const config = p[kind], closes = bars.map(bar => bar.c), averages = memo("volume" + config.volumePeriod, () => indicators.sma(bars.map(bar => bar.v), config.volumePeriod)), result = [];
    const fast = kind === "pullback" ? memo("sma" + p.ma.periods[0], () => indicators.sma(parameters.priceValues(originalBars, settings, "sma"), p.ma.periods[0]), "sma") : null, slow = kind === "pullback" ? memo("sma" + p.ma.periods[1], () => indicators.sma(parameters.priceValues(originalBars, settings, "sma"), p.ma.periods[1]), "sma") : null;
    const band = kind === "squeeze" ? memo("boll" + p.boll.period, () => indicators.boll(parameters.priceValues(originalBars, settings, "boll"), p.boll.period), "boll") : null;
    const widths = band ? band.middle.map((value, i) => Number.isFinite(value) && value > 0 ? (band.upper[i] - band.lower[i]) / value * 100 : null) : null;
    const minima = []; let head = 0, armed = -Infinity;
    for (const [i, bar] of bars.entries()) {
      if (!Number.isFinite(bar.c)) { armed = -Infinity; minima.length = 0; head = 0; result.push(null); continue; }
      const ratio = averages[i - 1] > 0 ? bar.v / averages[i - 1] : null;
      const line = kind === "pullback" ? fast[i] : band.upper[i], previousLine = kind === "pullback" ? fast[i - 1] : band.upper[i - 1];
      const ready = Number.isFinite(bar.c) && Number.isFinite(ratio) && Number.isFinite(line) && (kind === "pullback" ? Number.isFinite(slow[i]) : i >= config.lookback + p.boll.period - 1);
      if (kind === "pullback" && (!ready || bar.c < slow[i])) armed = -Infinity;
      const cross = (adjacency ? adjacency[i] : adjacent(bars, i, period)) && Number.isFinite(previousLine) && bars[i - 1].c <= previousLine && bar.c > line;
      result.push(ready ? Number(i - armed <= config.window && cross && ratio >= config.expand && (kind !== "pullback" || fast[i] > slow[i])) : null);
      // Prepare only after checking this candle: the confirmation must occur later.
      if (kind === "pullback") {
        if (ready && fast[i] > slow[i] && bar.c <= fast[i] && bar.c >= fast[i] * (1 - config.near / 100) && ratio <= config.shrink) armed = i;
      } else {
        while (head < minima.length && minima[head] < i - config.lookback) head++;
        if (i >= config.lookback + p.boll.period - 1 && Number.isFinite(widths[i]) && minima[head] !== undefined && widths[i] <= widths[minima[head]] * config.tolerance) armed = i;
        if (Number.isFinite(widths[i])) { while (minima.length > head && widths[minima.at(-1)] >= widths[i]) minima.pop(); minima.push(i); }
      }
    }
    return result;
  }
  function maPullbackSeries(bars, p, period, adjacency, memo, settings) {
    const config = p.maPullback, closes = parameters.priceValues(bars, settings, "maPullback");
    const fast = memo("sma" + config.fast, () => indicators.sma(closes, config.fast), "maPullback");
    const mid = memo("sma" + config.mid, () => indicators.sma(closes, config.mid), "maPullback");
    const trend = memo("sma" + config.trend, () => indicators.sma(closes, config.trend), "maPullback");
    const minIndex = Math.max(1, config.slopeDays), result = [];
    for (let i = 0; i < bars.length; i++) {
      const ready = i >= minIndex && (adjacency ? adjacency[i] : adjacent(bars, i, period))
        && [fast[i], mid[i], fast[i - 1], mid[i - 1], trend[i], trend[i - config.slopeDays]].every(v => Number.isFinite(v) && v > 0);
      if (!ready) { result.push(null); continue; }
      const ma60Up = trend[i] > trend[i - config.slopeDays];
      const prevGap = (fast[i - 1] - mid[i - 1]) / mid[i - 1] * 100;
      const currGap = (fast[i] - mid[i]) / mid[i] * 100;
      const hit = ma60Up && fast[i - 1] > mid[i - 1] && currGap < prevGap
        && currGap >= -config.belowPct && currGap <= config.nearPct;
      result.push(Number(hit));
    }
    return result;
  }
  function memoSeries(cache, key, create) {
    const value = cache.has(key) ? cache.get(key) : create();
    cache.delete(key); cache.set(key, value);
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    return value;
  }
  function stallHistory(bars, config) {
    const result = { buy: [], sell: [], reboundReady: [], lowIndex: [], highIndex: [], readyStart: [] };
    const highs = [], lows = []; let highHead = 0, lowHead = 0, lowIndex = -1, highIndex = -1, peakIndex = -1, valid = 0, readyStart = -1;
    for (const [i, bar] of bars.entries()) {
      while (highHead < highs.length && highs[highHead] < i - config.lookback) highHead++;
      while (lowHead < lows.length && lows[lowHead] < i - config.lookback) lowHead++;
      if (![bar.h, bar.l, bar.c].every(Number.isFinite)) {
        highs.length = lows.length = 0; highHead = lowHead = valid = 0; lowIndex = highIndex = peakIndex = readyStart = -1;
        for (const key of Object.keys(result)) result[key].push(key.endsWith("Index") || key === "readyStart" ? -1 : null);
        continue;
      }
      const ready = valid++ >= config.lookback;
      if (ready && readyStart < 0) readyStart = i;
      if (ready && bar.h > bars[highs[highHead]].h) highIndex = i;
      if (ready && bar.l < bars[lows[lowHead]].l) {
        lowIndex = i;
        // The preparation window includes this low and N-1 earlier candles.
        // Keep this earlier high fixed; its expiry invalidates the preparation.
        peakIndex = highs[highHead] === i - config.lookback ? highs[highHead + 1] : highs[highHead];
      }
      const inWindow = lowIndex >= 0 && peakIndex !== undefined && peakIndex >= i - config.lookback + 1;
      const reboundReady = inWindow && (bars[peakIndex].h - bars[lowIndex].l) / bars[peakIndex].h * 100 + 1e-10 >= config.minDrop
        && (bar.c / bars[lowIndex].l - 1) * 100 + 1e-10 >= config.minRebound;
      result.reboundReady.push(ready ? Number(reboundReady) : null);
      result.buy.push(ready ? Number(reboundReady && i - lowIndex >= config.buyWait) : null);
      result.sell.push(ready ? Number(i - Math.max(readyStart, highIndex) >= config.sellWait) : null);
      result.lowIndex.push(lowIndex); result.highIndex.push(highIndex); result.readyStart.push(readyStart);
      // Equal extremes retain the latest price anchor, but never reset a timer.
      while (highs.length > highHead && bars[highs.at(-1)].h <= bar.h) highs.pop();
      while (lows.length > lowHead && bars[lows.at(-1)].l >= bar.l) lows.pop();
      highs.push(i); lows.push(i);
    }
    return result;
  }
  function collectSeries(bars, strategy, period, prepared = null) {
    if (!prepared) strategy = normalizeStrategy(strategy);
    const issue = referenceIssue(strategy, prepared?.cycleContext?.basePeriod || period, prepared?.referenceData);
    if (issue) throw new Error(issue);
    const p = resolveStrategyParameters(strategy.parameters, period, prepared?.cycleContext?.basePeriod || period), descriptors = new Map(parameterCatalog(p, period, prepared?.cycleContext?.basePeriod || period, strategy.parameters).map(row => [row.key, row]));
    const volumes = prepared?.volumes || bars.map(bar => bar.v), cache = prepared?.seriesCache || new Map(), result = {};
    const priceSignature = JSON.stringify(strategy.parameters.priceSources);
    const inputs = prepared ? (prepared.priceInputCache ||= new Map()) : new Map();
    for (const key of usedKeys(strategy)) {
      const row = descriptors.get(key);
      if (!row) throw new Error("策略条件中的指标已不存在，请重新选择：" + key);
      const { kind, output, lookback: n } = row;
      const priceInput = memoSeries(inputs, priceSignature + ":" + row.priceKind + ":" + (row.priceRole || ""), () => {
        const input = parameters.priceRoles[row.priceKind] ? parameters.priceBars(bars, strategy.parameters, row.priceKind) : bars;
        return { input, closes: kind === "regression" ? parameters.priceValues(bars, strategy.parameters, "regression", row.priceRole) : input.map(bar => bar.c) };
      });
      const { input, closes } = priceInput;
      const memo = (key, create, priceKind = row.priceKind) => {
        const identity = priceKind === "regression" ? parameters.priceNames[parameters.resolvePriceSource(strategy.parameters, "regression", row.priceRole)] : parameters.priceSummary(strategy.parameters, priceKind);
        return memoSeries(cache, period + ":" + priceSignature + ":" + identity + ":" + key, create);
      };
      if (kind === "price") result[key] = output === "selected" ? parameters.priceValues(bars, strategy.parameters, "selectedPrice") : bars.map(bar => bar[output]);
      else if (["sma", "ema", "wma", "hma", "dema", "tema", "regression"].includes(kind)) result[key] = memo(kind + n, () => indicators[kind](closes, n));
      else if (kind === "volume") result[key] = output === "value" ? volumes : memo("volume" + n, () => indicators.sma(volumes, n));
      else if (kind === "vwma") result[key] = memo(kind + n, () => indicators.vwma(input, n));
      else if (["highest", "lowest"].includes(kind)) result[key] = memo(kind + n, () => { const extremes = indicators.rollingExtreme(closes, n, kind === "highest"); return closes.map((value, i) => Number.isFinite(value) && i ? extremes[i - 1] : null); });
      else if (kind === "bbi") result[key] = memo(kind + JSON.stringify(p.bbi), () => indicators.bbi(closes, p.bbi.periods));
      else if (kind === "boll") result[key] = memo(kind + p.boll.period, () => indicators.boll(closes, p.boll.period))[output];
      else if (kind === "donchian") result[key] = memo("channel" + p.donchian.period, () => indicators.donchian(input, p.donchian.period))[output];
      else if (["supertrend", "chandelier"].includes(kind)) result[key] = memo(kind + JSON.stringify(p[kind]), () => kind === "supertrend" ? indicators.supertrend(input, p[kind].period, p[kind].multiplier) : { line: indicators.chandelier(input, p[kind].period, p[kind].atrPeriod, p[kind].multiplier) })[output];
      else if (["pullback", "squeeze"].includes(kind)) result[key] = memo(kind + JSON.stringify([p[kind], p.ma, p.boll]), () => setupSeries(bars, p, kind, period, prepared?.adjacency, memo, strategy.parameters));
      else if (kind === "maPullback") result[key] = memo("maPullback" + JSON.stringify(p.maPullback), () => maPullbackSeries(bars, p, period, prepared?.adjacency, memo, strategy.parameters));
      else if (kind === "stall") result[key] = memo("stall" + JSON.stringify(p.stall), () => stallHistory(input, p.stall))[output];
      else if (["market", "industry", "higher"].includes(kind)) result[key] = memo(kind + JSON.stringify(p[row.group]), () => referenceSeries(bars, kind, p, period, prepared, strategy.parameters))[output];
      else if (kind === "macd") result[key] = memo(kind + JSON.stringify(p.macd), () => indicators.macd(closes, p.macd.fast, p.macd.slow, p.macd.signal))[output];
      else if (kind === "kdj") result[key] = memo(kind + JSON.stringify(p.kdj), () => indicators.kdj(input, p.kdj.period, p.kdj.k, p.kdj.d))[output];
      else if (["rsi", "wr", "bias", "rangeReturn"].includes(kind)) result[key] = memo(kind + n, () => kind === "wr" ? indicators.williams(input, n) : indicators[{ rsi: "rsi", bias: "bias", rangeReturn: "roc" }[kind]](closes, n));
      else if (kind === "dailyReturn") result[key] = memo(kind, () => bars.map((bar, i) => { const prior = indicators.previousPrice(bar, strategy.parameters, "rangeReturn"); return Number.isFinite(prior) && prior > 0 && Number.isFinite(closes[i]) ? (closes[i] / prior - 1) * 100 : null; }));
      else if (["cci", "atr", "mfi", "cmf"].includes(kind)) result[key] = memo(kind + p[kind].period, () => indicators[kind](input, p[kind].period));
      else if (kind === "obv") { const raw = memo("obv", () => indicators.obv(input)); result[key] = output === "value" ? raw : memo("obvMa" + p.obv.signal, () => indicators.sma(raw, p.obv.signal)); }
      else if (kind === "dmi") result[key] = memo(kind + p.dmi.period, () => indicators.dmi(input, p.dmi.period))[output];
      else if (kind === "trix") result[key] = memo(kind + JSON.stringify(p.trix), () => indicators.trix(closes, p.trix.period, p.trix.signal))[output === "value" ? "trix" : "signal"];
      else { const raw = memo(kind + p[kind].period, () => indicators[kind](closes, p[kind].period)); result[key] = output === "value" ? raw : memo(kind + JSON.stringify(p[kind]) + "signal", () => indicators.sma(raw, p[kind].signal)); }
    }
    return result;
  }
  function tradingSlots(period) {
    return new Map([570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, j) => start + (j + 1) * Number(period))).map((minute, i) => [minute, i]));
  }
  function adjacent(bars, i, period, preparedSlots = null) {
    if (i < 1) return false;
    if (["day", "week", "month", "cycle"].includes(period)) return true;
    const slots = preparedSlots || tradingSlots(period);
    const minute = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const previous = slots.get(minute(bars[i - 1].time)) ?? -1, current = slots.get(minute(bars[i].time)) ?? -1;
    return bars[i - 1].date === bars[i].date ? previous >= 0 && current === previous + 1 : previous === slots.size - 1 && current === 0;
  }
  function evaluate(side, series, bars, i, period, adjacency = null, context = null) {
    if (!side.conditions.length) return { ready: true, value: false };
    const read = (key, index) => context && key.startsWith("stall:") ? (index === i ? context.values : context.previous)[key] : series[key][index];
    const values = side.conditions.map(row => {
      if (context && !context.active && [row.left, row.right.series].some(key => key?.startsWith("stall:"))) return { ready: true, value: false };
      const a = read(row.left, i), b = row.right.series ? read(row.right.series, i) : row.right.value;
      if (!Number.isFinite(a) || !Number.isFinite(b)) return { ready: false, value: false };
      if (row.operator.startsWith("cross")) {
        const pa = read(row.left, i - 1), pb = row.right.series ? read(row.right.series, i - 1) : row.right.value;
        if (!(adjacency ? adjacency[i] : adjacent(bars, i, period)) || !Number.isFinite(pa) || !Number.isFinite(pb)) return { ready: false, value: false };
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
  function marketRange(bars, period = "day") {
    const last = bars.at(-1)?.date || "";
    const end = period === "cycle" ? bars.reduce((latest, bar) => {
      const confirmed = typeof bar.cycle?.confirmedAt === "string" ? bar.cycle.confirmedAt.slice(0, 10) : "";
      return confirmed > latest ? confirmed : latest;
    }, last) : last;
    const first = bars[0], start = period === "cycle" ? (first?.cycle?.labelStart || first?.cycle?.start || first?.date || "").slice(0, 10) : first?.date || "";
    return { start, end };
  }
  function validateMarket({ bars, period = "day", start, end, baseBars, cycleContext }) {
    if (!Object.hasOwn(parameters.ratios, period) || !Array.isArray(bars) || !bars.length) throw new Error("当前没有可回测行情。");
    let previous = "";
    bars.forEach(bar => {
      const stamp = bar.date + " " + bar.time;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bar.date) || !/^\d{2}:\d{2}$/.test(bar.time) || stamp <= previous
        || ![bar.o, bar.h, bar.l, bar.c].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(bar.v) || bar.v < 0
        || bar.h < Math.max(bar.o, bar.c, bar.l) || bar.l > Math.min(bar.o, bar.c)) throw new Error("行情顺序或价格无效，无法回测。");
      previous = stamp;
    });
    const range = marketRange(bars, period);
    start = start || range.start; end = end || range.end;
    const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
    if (!validDate(start) || !validDate(end) || start > end || start < range.start || end > range.end) throw new Error("回测日期须在已载入行情范围内，开始日期不得晚于结束日期。");
    const dateBars = period === "cycle" && Array.isArray(baseBars) ? baseBars : bars;
    const indices = dateBars.map((bar, i) => bar.date >= start && bar.date <= end ? i : -1).filter(i => i >= 0);
    if (!indices.length) throw new Error("所选日期内没有实际K线。");
    if (period === "cycle") {
      if (!cycleContext || !Object.hasOwn(parameters.ratios, cycleContext.basePeriod) || cycleContext.basePeriod === "cycle"
        || !Array.isArray(baseBars) || !baseBars.length) throw new Error("涨跌段回测需要基础K线及统一区间上下文。");
      validateMarket({ bars: baseBars, period: cycleContext.basePeriod });
      const baseAt = new Map(baseBars.map((bar, index) => [bar.date + " " + bar.time, index]));
      for (const bar of bars) {
        const cycle = bar.cycle;
        if (!cycle || !baseAt.has(cycle.start) || !baseAt.has(cycle.end)
          || cycle.start > cycle.end) throw new Error("涨跌段区间或确认时间无效。");
        if (cycle.confirmedAt) {
          const index = cycle.confirmationIndex ?? baseAt.get(cycle.confirmedAt);
          if (!Number.isInteger(index) || index <= baseAt.get(cycle.end) || index >= baseBars.length
            || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(cycle.confirmedAt) || !Number.isFinite(Date.parse(cycle.confirmedAt.replace(" ", "T")))
            || cycle.confirmedAt < baseBars[index].date + " " + baseBars[index].time) throw new Error("涨跌段区间或确认时间无效。");
        }
      }
    }
    return { bars, period, start, end, indices, baseBars, cycleContext };
  }
  function prepareSimulation(market, referenceData = null) {
    if (market.period === "cycle") {
      const signalBars = market.bars, baseBars = market.baseBars;
      const baseAt = new Map(baseBars.map((bar, index) => [bar.date + " " + bar.time, index]));
      const confirmations = new Map(signalBars.flatMap((bar, index) => bar.cycle.confirmedAt
        ? [[bar.cycle.confirmationIndex ?? baseAt.get(bar.cycle.confirmedAt), { index, at: bar.cycle.confirmedAt }]] : []));
      const cycleIndexByBase = new Map();
      signalBars.forEach((bar, index) => {
        for (let i = baseAt.get(bar.cycle.start); i <= baseAt.get(bar.cycle.end); i++) cycleIndexByBase.set(i, index);
      });
      return { ...market, signalBars, bars: baseBars, confirmations, cycleIndexByBase, referenceData,
        indices: baseBars.map((bar, i) => bar.date >= market.start && bar.date <= market.end ? i : -1).filter(i => i >= 0),
        closes: signalBars.map(bar => bar.c), volumes: signalBars.map(bar => bar.v),
        adjacency: signalBars.map((bar, i) => i > 0), seriesCache: new Map() };
    }
    const { bars, period } = market, slots = ["day", "week", "month"].includes(period) ? null : tradingSlots(period);
    return { ...market, referenceData, closes: bars.map(bar => bar.c), volumes: bars.map(bar => bar.v),
      adjacency: bars.map((bar, i) => adjacent(bars, i, period, slots)), seriesCache: new Map() };
  }
  function* simulate(input) {
    const strategy = normalizeStrategy(input.strategy, input.riskOptimization);
    const prepared = prepareSimulation(validateMarket(input), input.referenceData);
    if (input.riskOptimization != null) return yield* simulateOptimizedRisk(prepared, strategy, input.riskOptimization);
    return yield* simulateWithControls(prepared, strategy);
  }
  function normalizeRiskOptimization(value = {}) {
    const options = normalizeSearch({ riskMode: "range", stopLossRange: value.stopLossRange, takeProfitRange: value.takeProfitRange });
    return { stopLossRange: clone(options.stopLossRange), takeProfitRange: clone(options.takeProfitRange) };
  }
  function* simulateOptimizedRisk(prepared, strategy, rawOptions) {
    const options = normalizeRiskOptimization(rawOptions), grid = riskGrid({ ...options, riskMode: "range" });
    const baselineResult = yield* simulateWithControls(prepared, withoutExitControls(strategy));
    let best = null;
    for (const [index, values] of grid.entries()) {
      const candidate = clone(strategy); Object.assign(candidate.risk, values);
      if (values.stopLoss === null) candidate.risk.stopEvents.types = [];
      if (values.takeProfit === null) candidate.risk.takeEvents.types = [];
      const iterator = simulatePrepared(prepared, candidate, true); let step;
      do {
        step = iterator.next();
        if (!step.done) yield { ...step.value, stage: "止盈止损优选", riskProcessed: index, riskTotal: grid.length };
      } while (!step.done);
      const summary = step.value.summary;
      if (!best || summary.totalReturn > best.summary.totalReturn || (summary.totalReturn === best.summary.totalReturn
        && (summary.maxDrawdown < best.summary.maxDrawdown || (summary.maxDrawdown === best.summary.maxDrawdown
          && ((values.stopLoss ?? Infinity) < (best.strategy.risk.stopLoss ?? Infinity)
            || (values.stopLoss === best.strategy.risk.stopLoss && (values.takeProfit ?? Infinity) < (best.strategy.risk.takeProfit ?? Infinity))))))) best = { strategy: candidate, summary };
      yield { processed: index + 1, total: grid.length, stage: "止盈止损优选", riskProcessed: index + 1, riskTotal: grid.length };
    }
    const result = yield* simulatePrepared(prepared, best.strategy);
    result.riskEffect = riskEffect(baselineResult.summary, result.summary, result.exitCounts, best.strategy);
    result.riskOptimization = { ...options, baselineResult, tested: grid.length, objective: "return", scope: "full" };
    return result;
  }
  function* simulateWithControls(prepared, strategy) {
    const result = yield* simulatePrepared(prepared, strategy);
    const before = exitControlsEnabled(strategy) ? yield* simulatePrepared(prepared, withoutExitControls(strategy), true) : result;
    result.riskEffect = riskEffect(before.summary, result.summary, result.exitCounts, strategy);
    return result;
  }
  function exitControlsEnabled(strategy) {
    const risk = strategy.risk;
    return risk.stopLoss !== null || risk.takeProfit !== null || risk.stopEvents.types.length > 0 || risk.takeEvents.types.length > 0;
  }
  function withoutExitControls(strategy) {
    const result = clone(strategy);
    Object.assign(result.risk, { stopLoss: null, takeProfit: null, stopEvents: { ...result.risk.stopEvents, types: [] }, takeEvents: { ...result.risk.takeEvents, types: [] } });
    return result;
  }
  function riskEffect(before, after, exits, strategy) {
    return { enabled: Boolean(exitControlsEnabled(strategy)), before, after, exits,
      change: { totalReturn: after.totalReturn - before.totalReturn, maxDrawdown: after.maxDrawdown - before.maxDrawdown,
        winRate: before.winRate === null || after.winRate === null ? null : after.winRate - before.winRate,
        closedTrades: after.closedTrades - before.closedTrades, profit: after.equity - before.equity } };
  }
  function baseOpeningAt(bar, period) {
    if (["day", "week", "month"].includes(period)) return (bar.startDate || bar.date) + " 09:30";
    const [hour, minute] = bar.time.split(":").map(Number), opening = hour * 60 + minute - Number(period);
    return bar.date + " " + String(Math.floor(opening / 60)).padStart(2, "0") + ":" + String(opening % 60).padStart(2, "0");
  }
  function* simulatePrepared(prepared, strategy, summaryOnly = false) {
    const { bars, period, start, end, indices, adjacency } = prepared;
    const signalBars = prepared.signalBars || bars;
    const series = collectSeries(signalBars, strategy, period, prepared), fee = strategy.costs.fee / 100, slip = strategy.costs.slippage / 100;
    const stallKeys = Object.keys(series).filter(key => key.startsWith("stall:"));
    const stallConfig = stallKeys.length ? resolveStrategyParameters(strategy.parameters, period).stall : null;
    const stall = stallConfig ? memoSeries(prepared.seriesCache,
      "stallSimulation" + JSON.stringify([stallConfig, strategy.parameters.priceSources]), () => stallHistory(parameters.priceBars(signalBars, strategy.parameters, "stall"), stallConfig)) : null;
    const stallSideKeys = stall ? Object.fromEntries(["entry", "exit"].map(side => [side,
      new Set(strategy[side].conditions.flatMap(row => [row.left, row.right.series].filter(Boolean)))])) : null;
    if (stall && !summaryOnly) for (const key of stallKeys) series[key] = [...series[key]];
    // Only history is cached. Fill anchors, consumed rounds and side values belong to this replay.
    let usedLow = -1, rearmStart = -1;
    let previousEntry = { "stall:buy": null, "stall:sell": null }, previousExit = { ...previousEntry };
    const risk = strategy.risk;
    const volume = risk.takeEvents.types.length || risk.stopEvents.types.length ? memoSeries(prepared.seriesCache,
      "volumeStates" + JSON.stringify([risk.volumePeriod, risk.volumeRecordPeriod, risk.volumeMultiplier, risk.shrinkMultiplier]), () => volumeStates(bars, risk, prepared.cycleContext?.basePeriod || period)) : null;
    const trades = [], signals = [], curve = [], initial = strategy.capital;
    let cash = initial, holding = null, pending = null, peak = initial, drawdown = 0, unavailable = 0, last = null;
    const first = bars[indices[0]], benchmarkUnits = initial / (first.o * (1 + slip) * (1 + fee));
    for (const [step, i] of indices.entries()) {
      const bar = bars[i], confirmation = period === "cycle" ? prepared.confirmations.get(i) : null;
      const signalIndex = period === "cycle" ? (confirmation && confirmation.at <= end + " 23:59" ? confirmation.index : undefined) : i;
      const openingEquity = cash + (holding ? holding.units * bar.o : 0);
      const openingAt = period === "cycle" ? baseOpeningAt(bar, prepared.cycleContext.basePeriod) : bar.date + " " + bar.time;
      if (pending && (period !== "cycle" || openingAt >= pending.date + " " + pending.time)) {
        const signal = pending;
        signal.status = "executed"; signal.executionIndex = i;
        const openingDate = openingAt.slice(0, 10), openingTime = openingAt.slice(11);
        if (period === "cycle") signal.executionAt = openingAt;
        if (signal.type === "buy") {
          const budget = cash * strategy.position / 100, price = bar.o * (1 + slip), units = budget / (price * (1 + fee));
          cash -= budget;
          holding = { id: trades.length + 1, status: "open", buyIndex: i, ...(period === "cycle" ? { buyCycleIndex: prepared.cycleIndexByBase.get(i) } : {}), buySignalIndex: signal.index, buyDate: openingDate, buyTime: openingTime, ...(period === "cycle" ? { buyBarAt: bar.date + " " + bar.time } : {}),
            buyPrice: price, buyFee: units * price * fee, units, budget, sellIndex: null, sellPrice: null, sellFee: null, reason: "", holdBars: 1, netProfit: 0, returnPct: 0 };
          trades.push(holding); signal.tradeId = holding.id;
          if (stall) usedLow = stall.lowIndex[signal.cycleIndex ?? signal.index];
        } else {
          const price = bar.o * (1 - slip), sellFee = holding.units * price * fee, proceeds = holding.units * price - sellFee;
          cash += proceeds;
          Object.assign(holding, { status: "closed", sellIndex: i, sellSignalIndex: signal.index, sellDate: openingDate, sellTime: openingTime, ...(period === "cycle" ? { sellBarAt: bar.date + " " + bar.time } : {}), sellPrice: price, sellFee,
            netProfit: proceeds - holding.budget, returnPct: (proceeds / holding.budget - 1) * 100, holdBars: i - holding.buyIndex + 1, reason: signal.reasons.join("、") });
          signal.tradeId = holding.id; holding = null;
          if (stall) rearmStart = period === "cycle" ? prepared.cycleIndexByBase.get(i) : i;
        }
        pending = null;
      }
      const equity = cash + (holding ? holding.units * bar.c : 0);
      peak = Math.max(peak, equity); drawdown = Math.max(drawdown, (1 - equity / peak) * 100);
      if (holding) Object.assign(holding, { holdBars: i - holding.buyIndex + 1, netProfit: holding.units * bar.c - holding.budget, returnPct: (holding.units * bar.c / holding.budget - 1) * 100 });
      last = { index: i, date: bar.date, time: bar.time, openingEquity, equity, benchmark: benchmarkUnits * bar.c, position: holding ? holding.units * bar.c / equity * 100 : 0 };
      if (!summaryOnly) curve.push(last);
      let entryContext = null, exitContext = null;
      if (stall && signalIndex !== undefined) {
        const ready = Number.isFinite(stall.buy[signalIndex]);
        const entryValues = {
          "stall:buy": ready ? Number(Boolean(stall.buy[signalIndex]) && stall.lowIndex[signalIndex] > usedLow && stall.lowIndex[signalIndex] >= rearmStart) : null,
          "stall:sell": ready ? Number(signalIndex - Math.max(stall.readyStart[signalIndex], stall.highIndex[signalIndex], rearmStart) >= stallConfig.sellWait) : null
        };
        const exitValues = {
          "stall:buy": holding && ready ? Number(Boolean(stall.reboundReady[signalIndex]) && signalIndex - Math.max((holding.buyCycleIndex ?? holding.buyIndex), stall.lowIndex[signalIndex]) >= stallConfig.buyWait) : null,
          "stall:sell": holding && ready ? Number(signalIndex - Math.max((holding.buyCycleIndex ?? holding.buyIndex), stall.highIndex[signalIndex]) >= stallConfig.sellWait) : null
        };
        entryContext = { active: !holding, values: entryValues, previous: previousEntry };
        exitContext = { active: Boolean(holding), values: exitValues, previous: previousExit };
        previousEntry = entryValues; previousExit = exitValues;
        if (!summaryOnly) for (const key of stallKeys) series[key][signalIndex] = stallSideKeys[holding ? "exit" : "entry"].has(key)
          ? (holding ? exitValues : entryValues)[key] : ready ? 0 : null;
      }
      const buy = signalIndex === undefined ? { ready: true, value: false } : evaluate(strategy.entry, series, signalBars, signalIndex, period, adjacency, entryContext);
      const sell = signalIndex === undefined ? { ready: true, value: false } : evaluate(strategy.exit, series, signalBars, signalIndex, period, adjacency, exitContext), reasons = [];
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
      if (type && !pending) {
        const signalAt = period === "cycle" && signalIndex !== undefined ? confirmation.at : bar.date + " " + bar.time;
        pending = { type, index: i, ...(period === "cycle" ? { cycleIndex: signalIndex } : {}), date: signalAt.slice(0, 10), time: signalAt.slice(11), status: "pending", executionIndex: null, tradeId: null, reasons: type === "buy" ? ["买入条件"] : reasons };
        signals.push(pending);
      }
      if (step % 256 === 0) yield { processed: step + 1, total: indices.length };
    }
    const closed = trades.filter(row => row.status === "closed");
    const exitCounts = { stopLoss: closed.filter(row => row.reason.includes("止损")).length, takeProfit: closed.filter(row => row.reason.includes("止盈")).length };
    const summary = { totalReturn: (last.equity / initial - 1) * 100, benchmarkReturn: (last.benchmark / initial - 1) * 100, maxDrawdown: drawdown,
      closedTrades: closed.length, winRate: closed.length ? closed.filter(row => row.netProfit > 0).length / closed.length * 100 : null,
      equity: last.equity, position: last.position, floatingProfit: holding?.netProfit || 0, unavailable, pendingSignals: pending ? 1 : 0 };
    summary.excessReturn = summary.totalReturn - summary.benchmarkReturn;
    if (summaryOnly) return { summary, exitCounts };
    let cycleOutput = {};
    if (period === "cycle") {
      const cycleForBase = index => prepared.cycleIndexByBase.get(index) ?? -1;
      cycleOutput = { cycleContext: prepared.cycleContext, cycleIntervals: signalBars.map(bar => bar.cycle),
        baseCurve: curve.map(row => ({ ...row, baseIndex: row.index, index: cycleForBase(row.index), baseOpen: bars[row.index].o, baseClose: bars[row.index].c })),
        baseSignals: signals.map(row => ({ ...row })), baseTrades: trades.map(row => ({ ...row })) };
      const projected = [], groups = new Map();
      for (const row of cycleOutput.baseCurve) {
        if (!groups.has(row.index)) groups.set(row.index, { ...row });
        else groups.set(row.index, { ...row, openingEquity: groups.get(row.index).openingEquity });
      }
      projected.push(...groups.values());
      curve.splice(0, curve.length, ...projected);
      for (const signal of signals) {
        signal.baseIndex = signal.index; signal.evaluatedCycleIndex = signal.cycleIndex ?? null; signal.index = cycleForBase(signal.index);
        signal.executionBaseIndex = signal.executionIndex;
        if (signal.executionIndex !== null) signal.executionIndex = cycleForBase(signal.executionIndex);
      }
      for (const trade of trades) {
        trade.buyBaseIndex = trade.buyIndex; trade.sellBaseIndex = trade.sellIndex;
        trade.buyIndex = cycleForBase(trade.buyIndex);
        if (trade.sellIndex !== null) trade.sellIndex = cycleForBase(trade.sellIndex);
        trade.buySignalIndex = cycleForBase(trade.buySignalIndex);
        if (trade.sellSignalIndex !== undefined) trade.sellSignalIndex = cycleForBase(trade.sellSignalIndex);
      }
    }
    return { ...cycleOutput, version: 1, strategy, period, start, end, observedStart: first.date + " " + first.time, observedEnd: bars[indices.at(-1)].date + " " + bars[indices.at(-1)].time,
      signals, trades, curve, series, volumeStates: volume, seriesLabels: Object.fromEntries(catalog(strategy, period, prepared.cycleContext?.basePeriod || period).filter(row => Object.hasOwn(series, row.key)).map(row => [row.key, row.label])),
      signalWindowStats: computeSignalWindowStats(bars, signals, period),
      priceWarnings: [...new Set(catalog(strategy, period).filter(row => usedKeys(strategy).includes(row.key) && parameters.priceRoles[row.priceKind]).flatMap(row => parameters.priceWarnings(signalBars, strategy.parameters, row.priceKind)))],
      summary, exitCounts, effectiveParameters: resolveStrategyParameters(strategy.parameters, period, prepared.cycleContext?.basePeriod || period),
      referenceMeta: { signature: prepared.referenceData?.signature || null, frame: higherPeriod(prepared.cycleContext?.basePeriod || period),
        sources: Object.fromEntries(referenceRequirements(strategy).map(source => {
          const value = source === "daily" ? prepared.referenceData.stockDaily : prepared.referenceData.references[source];
          return [source, { id: value.id || null, name: value.name, signature: value.signature }];
        })) } };
  }
  function summarizeReturnBucket(entries) {
    const validValues = entries.filter(item => item.status === "valid" && Number.isFinite(item.returnPct)).map(item => item.returnPct);
    const valid = validValues.length, up = validValues.filter(v => v > 0).length, down = validValues.filter(v => v < 0).length, flat = valid - up - down;
    const sorted = [...validValues].sort((a, b) => a - b);
    const mean = valid ? validValues.reduce((sum, v) => sum + v / valid, 0) : null;
    const median = valid ? (valid % 2 ? sorted[(valid - 1) / 2] : sorted[valid / 2 - 1] / 2 + sorted[valid / 2] / 2) : null;
    return {
      total: entries.length,
      valid,
      pending: entries.filter(item => item.status === "pending").length,
      missing: entries.filter(item => item.status === "missing").length,
      up,
      down,
      flat,
      upRate: valid ? (up / valid) * 100 : null,
      mean,
      median,
      min: valid ? sorted[0] : null,
      max: valid ? sorted[valid - 1] : null
    };
  }
  function computeSignalWindowStats(bars = [], signals = [], period = "day") {
    const validClose = v => Number.isFinite(v) && v > 0;
    const buys = (signals || []).filter(row => row?.type === "buy");
    const rows = buys.map(signal => {
      const idx = signal.baseIndex ?? signal.index;
      const anchor = bars[idx];
      const recent10 = idx >= 10 && validClose(anchor?.c) && validClose(bars[idx - 10]?.c)
        ? { status: "valid", returnPct: (anchor.c / bars[idx - 10].c - 1) * 100, startDate: bars[idx - 10].date, endDate: anchor.date }
        : { status: "missing", returnPct: null, startDate: bars[idx - 10]?.date || null, endDate: anchor?.date || null };
      const forward = {};
      for (let k = 1; k <= 10; k++) {
        if (idx + k >= bars.length) {
          forward[String(k)] = { days: k, status: "pending", returnPct: null, targetDate: null };
        } else if (validClose(anchor?.c) && validClose(bars[idx + k]?.c)) {
          forward[String(k)] = { days: k, status: "valid", returnPct: (bars[idx + k].c / anchor.c - 1) * 100, targetDate: bars[idx + k].date };
        } else {
          forward[String(k)] = { days: k, status: "missing", returnPct: null, targetDate: bars[idx + k]?.date || null };
        }
      }
      return { index: idx, date: signal.date, time: signal.time, close: anchor?.c ?? null, recent10, forward };
    });
    const forwardSummary = {};
    for (let k = 1; k <= 10; k++) forwardSummary[String(k)] = summarizeReturnBucket(rows.map(row => row.forward[String(k)]));
    return {
      period,
      totalSignals: rows.length,
      rows,
      summary: {
        recent10: summarizeReturnBucket(rows.map(row => row.recent10)),
        forward: forwardSummary
      }
    };
  }
  function runBacktest(input) {
    const iterator = simulate(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  function windowRows(result, range) {
    if (result?.period === "cycle") {
      const start = result.cycleIntervals.find(row => row.end === range?.start)?.start || range?.start;
      const end = range?.end;
      return result.baseCurve.filter(row => !range || (row.date + " " + row.time >= start && row.date + " " + row.time <= (end?.length === 10 ? end + " 23:59" : end))
        && (range.firstIndex === undefined || row.index >= range.firstIndex) && (range.lastIndex === undefined || row.index <= range.lastIndex));
    }
    return (result?.curve || []).filter(row => !range || row.date >= range.start && row.date <= range.end
      && (range.firstIndex === undefined || row.index >= range.firstIndex) && (range.lastIndex === undefined || row.index <= range.lastIndex));
  }
  function windowPerformance(result, range = null) {
    const rows = windowRows(result, range);
    if (!rows.length) return null;
    const first = rows[0], last = rows.at(-1);
    if (!Number.isFinite(first.openingEquity) || first.openingEquity <= 0 || !Number.isFinite(last.equity)) return null;
    return { start: first.date, startTime: first.time, end: last.date, endTime: last.time,
      firstIndex: first.index, lastIndex: last.index, count: rows.length, startEquity: first.openingEquity, endEquity: last.equity,
      returnPct: (last.equity / first.openingEquity - 1) * 100 };
  }
  function windowTradeCount(result, range = null) {
    const rows = windowRows(result, range);
    if (!rows.length || !Array.isArray(result?.trades)) return null;
    const points = new Map(rows.map(row => [row.baseIndex ?? row.index, row]));
    return (result.baseTrades || result.trades).filter(trade => {
      const point = points.get(trade.sellIndex);
      return trade.status === "closed" && point && (trade.sellBarAt ? point.date + " " + point.time === trade.sellBarAt : point.date === trade.sellDate && point.time === trade.sellTime);
    }).length;
  }
  function windowBenchmark(result, bars, range = null) {
    const rows = windowRows(result, range);
    if (!rows.length) return null;
    const read = point => {
      if (result.period === "cycle") return { date: point.date, time: point.time, o: point.baseOpen, c: point.baseClose };
      const bar = bars?.[point.index];
      return Array.isArray(bar) ? { date: bar[0], time: bar[1], o: bar[2], c: bar[5] } : bar;
    };
    const first = rows[0], last = rows.at(-1), opening = read(first), closing = read(last), costs = result.strategy.costs;
    if (!opening || !closing || opening.date !== first.date || opening.time !== first.time || closing.date !== last.date || closing.time !== last.time
      || ![opening.o, closing.c].every(value => Number.isFinite(value) && value > 0)) return null;
    const costBasis = opening.o * (1 + costs.slippage / 100) * (1 + costs.fee / 100);
    return { start: first.date, startTime: first.time, end: last.date, endTime: last.time,
      firstIndex: first.index, lastIndex: last.index, count: rows.length, costBasis, returnPct: (closing.c / costBasis - 1) * 100 };
  }
  const searchObjectives = { balanced: "收益与回撤均衡", return: "总收益最高", drawdown: "最大回撤最低" };
  const searchDefaults = () => ({ objective: "balanced", depth: "tune", minimumTrades: 3, validationPercent: 30, maximumDrawdown: null,
    riskMode: "range", stopLossRange: { enabled: true, min: 2, max: 10, step: 2 }, takeProfitRange: { enabled: true, min: 5, max: 25, step: 5 } });
  function normalizeSearch(value = {}) {
    const result = { ...searchDefaults(), ...value };
    if (!Object.hasOwn(searchObjectives, result.objective) || !["quick", "tune"].includes(result.depth)) throw new Error("策略搜索目标或范围无效。");
    if (!Number.isInteger(result.minimumTrades) || result.minimumTrades < 1 || result.minimumTrades > 1000) throw new Error("最少平仓次数须为1—1000的整数。");
    if (![20, 30, 40].includes(result.validationPercent)) throw new Error("验证行情比例须为20%、30%或40%。");
    if (result.maximumDrawdown !== null && (!Number.isFinite(result.maximumDrawdown) || result.maximumDrawdown <= 0 || result.maximumDrawdown > 100)) throw new Error("最大回撤上限须大于0且不超过100%。");
    if (!["range", "current"].includes(result.riskMode)) throw new Error("止盈止损搜索方式无效。");
    for (const key of ["stopLossRange", "takeProfitRange"]) {
      const range = result[key] = { ...searchDefaults()[key], ...value[key] }, label = key === "stopLossRange" ? "止损" : "止盈";
      if (typeof range.enabled !== "boolean") throw new Error(label + "范围开关无效。");
      if (result.riskMode === "range" && range.enabled && (!Number.isFinite(range.min) || !Number.isFinite(range.max) || !Number.isFinite(range.step)
        || range.min < .01 || range.max < range.min || range.max > (key === "stopLossRange" ? 99.99 : 1000) || range.step < .01
        || [range.min, range.max, range.step].some(n => Math.abs(n * 100 - Math.round(n * 100)) > 1e-7))) throw new Error(label + "范围须填写有效的起点、终点与步长，最多两位小数，起点不高于终点。");
    }
    if (result.riskMode === "range") {
      if (!result.stopLossRange.enabled && !result.takeProfitRange.enabled) throw new Error("范围搜索至少启用止损或止盈一项；不带止盈止损会单独比较。");
      const count = range => range.enabled ? Math.floor((Math.round(range.max * 100) - Math.round(range.min * 100)) / Math.round(range.step * 100)) + 1 : 1;
      if (count(result.stopLossRange) * count(result.takeProfitRange) > 400) throw new Error("止盈止损组合超过400组，请扩大步长或缩小范围。");
    }
    return result;
  }
  function riskGrid(rawOptions) {
    const options = normalizeSearch(rawOptions);
    if (options.riskMode !== "range") return [];
    const values = range => !range.enabled ? [null] : Array.from({ length: Math.floor((Math.round(range.max * 100) - Math.round(range.min * 100)) / Math.round(range.step * 100)) + 1 },
      (_, i) => (Math.round(range.min * 100) + i * Math.round(range.step * 100)) / 100);
    return values(options.stopLossRange).flatMap(stopLoss => values(options.takeProfitRange).map(takeProfit => ({ stopLoss, takeProfit })));
  }
  function tuningTargets(strategy, period, basePeriod = period) {
    const keys = new Set(usedKeys(strategy)), targets = new Map();
    const add = (group, field, index = null) => targets.set([group, field, index].join(":"), { group, field, index });
    for (const row of catalog(strategy, period, basePeriod).filter(row => keys.has(row.key))) {
      const { group, kind, output } = row;
      if (!group || kind === "dailyReturn" || (kind === "volume" && output === "value") || (kind === "obv" && output === "value")) continue;
      if (group === "regression") { add(group, row.priceRole === "price" ? "period" : "period2"); continue; }
      if (group === "gmma") {
        const [, field, index] = row.key.match(/^gmma:(short|long)(\d+)$/);
        add(group, field, Number(index)); continue;
      }
      for (const [field, info] of Object.entries(parameters.definitions[group].fields)) {
        if (field === "signal" && output === "value" && ["roc", "mtm", "psy"].includes(kind)) continue;
        if (field === "signal" && kind === "macd" && output === "dif") continue;
        if (Array.isArray(info.value)) {
          const index = Number(row.key.split(":")[1]);
          if (Number.isInteger(index)) add(group, field, index);
          else strategy.parameters.dailyParameters[group][field].forEach((n, i) => add(group, field, i));
        } else add(group, field);
      }
    }
    return [...targets.values()];
  }
  function searchCandidates(rawStrategy, saved = [], rawOptions = {}, period = "day", deduplicate = true, basePeriod = period) {
    const base = normalizeStrategy(rawStrategy), options = normalizeSearch(rawOptions);
    if (!Array.isArray(saved) || saved.length > 100) throw new Error("搜索最多支持100个已保存策略。");
    const sources = [{ label: "当前策略", strategy: base }, ...Object.keys(templateNames).map(kind => ({ label: "模板", strategy: template(kind) })),
      ...saved.map(strategy => ({ label: "已保存", strategy: normalizeStrategy(strategy) }))];
    const candidates = [], signatures = new Set();
    for (const source of sources) {
      const groups = [...new Set(catalog(source.strategy, period, basePeriod).filter(row => usedKeys(source.strategy).includes(row.key)).map(row => row.group).filter(Boolean))];
      const variants = [{ factor: 1 }];
      if (options.depth === "tune") variants.push({ factor: .75 }, { factor: 1.25 },
        ...tuningTargets(source.strategy, period, basePeriod).flatMap(target => [.75, 1.25].map(factor => ({ factor, target }))));
      for (const { factor, target } of variants) {
        let strategy = clone(source.strategy);
        Object.assign(strategy, { capital: base.capital, position: base.position, costs: clone(base.costs), risk: clone(base.risk) });
        if (factor !== 1) {
          for (const group of groups) {
            const override = strategy.parameters.periodOverrides[groupPeriod(group, period, basePeriod)]?.[group];
            const values = override || strategy.parameters.dailyParameters[group];
            for (const [key, info] of Object.entries(parameters.definitions[group].fields)) {
              if (target && (group !== target.group || key !== target.field)) continue;
              if (!target && info.type === "number") continue;
              const scale = n => Math.max(info.minimum, Math.min(info.type === "number" ? info.maximum : override ? 12000 : 250, info.type === "number" ? Math.round(n * factor * 100) / 100 : Math.round(n * factor)));
              values[key] = Array.isArray(values[key]) ? values[key].map((n, i) => !target || i === target.index ? scale(n) : n) : scale(values[key]);
            }
          }
        }
        try {
          const before = groups.map(group => [group, clone(strategy.parameters.periodOverrides[groupPeriod(group, period, basePeriod)]?.[group] || strategy.parameters.dailyParameters[group])]);
          strategy = normalizeStrategy(strategy);
          if (before.some(([group, values]) => Object.entries(values).some(([key, data]) => Array.isArray(data)
            && JSON.stringify(data) !== JSON.stringify((strategy.parameters.periodOverrides[groupPeriod(group, period, basePeriod)]?.[group] || strategy.parameters.dailyParameters[group])[key])))) {
            if (factor === 1) throw new Error("策略条件的周期顺序无效。");
            continue;
          }
          const available = new Set(catalog(strategy, period).map(row => row.key));
          if (usedKeys(strategy).some(key => !available.has(key))) { if (factor === 1) throw new Error("策略条件中的指标已不存在，请重新选择。"); continue; }
        } catch (error) { if (factor === 1) throw error; continue; }
        const resolved = resolveStrategyParameters(strategy.parameters, period, basePeriod);
        const signature = JSON.stringify([strategy.entry, strategy.exit, strategy.parameters.priceSources, groups.map(group => [group, resolved[group]])]);
        if (deduplicate && signatures.has(signature)) continue;
        signatures.add(signature);
        const variant = factor === 1 ? "原参数" : target
          ? parameters.definitions[target.group].label.split(" ")[0] + " · " + parameters.definitions[target.group].fields[target.field].label + (target.index === null ? "" : target.index + 1) + "×" + factor
          : "周期×" + factor;
        candidates.push({ id: "candidate-" + candidates.length, source: source.label, name: strategy.name, variant,
          parameterSummary: groups.map(group => parameters.definitions[group].label.split(" ")[0] + " · " + (parameters.periodNames[groupPeriod(group, period, basePeriod)] || "不支持") + " " + parameters.summary(group, resolved[group])).join("；") || "价格条件", strategy });
      }
    }
    return candidates;
  }
  function searchScore(summary, objective) {
    return objective === "drawdown" ? -summary.maxDrawdown : summary.totalReturn - (objective === "balanced" ? summary.maxDrawdown : 0);
  }
  function availableCandidates(candidates, period, referenceData) {
    const skipped = [], identities = new Set();
    const rows = candidates.filter(candidate => {
      const reason = referenceIssue(candidate.strategy, period, referenceData);
      if (!reason) return true;
      const identity = candidate.name + candidate.source;
      if (!identities.has(identity)) { identities.add(identity); skipped.push({ name: candidate.name, source: candidate.source, reason }); }
      return false;
    });
    return { rows, skipped };
  }
  function* searchStrategies({ bars, baseBars, cycleContext, strategy, saved = [], period = "day", start, end, options: rawOptions, referenceData }) {
    const issue = referenceIssue(strategy, cycleContext?.basePeriod || period, referenceData);
    if (issue) throw new Error("当前策略无法搜索：" + issue + " 请先选择可运行的起始策略。");
    const options = normalizeSearch(rawOptions), available = availableCandidates(searchCandidates(strategy, saved, options, period, true, cycleContext?.basePeriod || period), cycleContext?.basePeriod || period, referenceData), originals = available.rows, grid = riskGrid(options);
    const candidates = options.riskMode === "current" ? originals : originals.flatMap(candidate => {
      const label = (stopLoss, takeProfit) => `止损${stopLoss === null ? "关闭" : stopLoss + "%"} / 止盈${takeProfit === null ? "关闭" : takeProfit + "%"}`;
      const without = { ...candidate, id: candidate.id + ":without", parentId: candidate.id, riskGroup: "without", riskSummary: "不带止盈止损", strategy: withoutExitControls(candidate.strategy) };
      return [without, ...grid.map((values, i) => {
        const controlled = clone(candidate.strategy); Object.assign(controlled.risk, values);
        if (values.stopLoss === null) controlled.risk.stopEvents.types = [];
        if (values.takeProfit === null) controlled.risk.takeEvents.types = [];
        return { ...candidate, id: candidate.id + ":risk-" + i, parentId: candidate.id, riskGroup: "range", riskSummary: label(values.stopLoss, values.takeProfit), strategy: controlled };
      })].map(row => ({ ...row, variant: row.variant + " · " + row.riskSummary }));
    });
    // Validate the complete input before splitting; training computations never see the validation suffix.
    const market = validateMarket({ bars, period, start, end, baseBars, cycleContext });
    ({ start, end } = market);
    const dateBars = period === "cycle" && Array.isArray(baseBars) ? baseBars : bars;
    const dates = [...new Set(market.indices.map(i => dateBars[i].date))];
    if (dates.length < 10) throw new Error("寻找最优策略至少需要10个已观察交易日期，请扩大回测范围。");
    const split = Math.floor(dates.length * (100 - options.validationPercent) / 100);
    const training = { start: dates[0], end: dates[split - 1] }, validation = { start: dates[split], end: dates.at(-1) };
    const sliceCycle = limitEnd => {
      const slicedBase = baseBars.filter(bar => bar.date <= limitEnd);
      const maxAt = slicedBase.length ? slicedBase.at(-1).date + " " + slicedBase.at(-1).time : limitEnd + " 23:59";
      const slicedBars = bars.filter(bar => bar.cycle.end <= maxAt).map(bar => bar.cycle.confirmedAt && bar.cycle.confirmedAt > maxAt
        ? { ...bar, cycle: { ...bar.cycle, confirmedAt: null, confirmationIndex: null } } : bar);
      return { slicedBars, slicedBase };
    };
    const trainSlice = period === "cycle" ? sliceCycle(training.end) : { slicedBars: bars.filter(bar => bar.date <= training.end), slicedBase: baseBars };
    const valSlice = period === "cycle" ? sliceCycle(validation.end) : { slicedBars: bars.filter(bar => bar.date <= validation.end), slicedBase: baseBars };
    const trainingBars = trainSlice.slicedBars, validationBars = valSlice.slicedBars;
    const trainingDateBars = period === "cycle" ? trainSlice.slicedBase : trainingBars;
    const validationDateBars = period === "cycle" ? valSlice.slicedBase : validationBars;
    training.bars = trainingDateBars.filter(bar => bar.date >= training.start).length;
    validation.bars = validationDateBars.filter(bar => bar.date >= validation.start).length;
    const preparedTraining = prepareSimulation({ bars: trainingBars, period, start: training.start, end: training.end,
      baseBars: trainSlice.slicedBase, cycleContext, indices: trainingDateBars.map((bar, i) => bar.date >= training.start ? i : -1).filter(i => i >= 0) }, referenceData);
    const preparedValidation = prepareSimulation({ bars: validationBars, period, start: validation.start, end: validation.end,
      baseBars: valSlice.slicedBase, cycleContext, indices: validationDateBars.map((bar, i) => bar.date >= validation.start ? i : -1).filter(i => i >= 0) }, referenceData);
    const ranked = [], rejected = [], excluded = { trades: 0, drawdown: 0 }, controlCaches = new Map([[preparedTraining, new Map()], [preparedValidation, new Map()]]);
    const groups = options.riskMode === "range" ? [{ key: "without", name: "不带止盈止损" }, { key: "range", name: "止盈止损范围" }].map(group => ({ ...group, tested: 0, eligible: 0, bestId: null })) : [];
    let baseline = null;
    function* evaluateCandidate(candidate, prepared, processed, total, stage) {
      const cache = controlCaches.get(prepared), cacheKey = candidate.parentId || candidate.id, enabled = exitControlsEnabled(candidate.strategy);
      let controlled = !enabled ? cache.get(cacheKey) : null;
      function* replay(settings, stageName) {
        const iterator = simulatePrepared(prepared, settings, true); let step;
        do {
          step = iterator.next();
          if (!step.done) yield { processed, total, stage: stageName, candidate: candidate.name + (candidate.riskSummary ? " · " + candidate.riskSummary : ""), bars: step.value.processed, totalBars: step.value.total };
        } while (!step.done);
        return step.value;
      }
      if (!controlled) controlled = yield* replay(candidate.strategy, stage);
      let before = controlled;
      if (enabled) before = cache.get(cacheKey) || (yield* replay(withoutExitControls(candidate.strategy), stage + " · 关闭止盈止损"));
      cache.set(cacheKey, before);
      return { summary: controlled.summary, effect: riskEffect(before.summary, controlled.summary, controlled.exitCounts, candidate.strategy) };
    }
    for (const [i, candidate] of candidates.entries()) {
      const evaluation = yield* evaluateCandidate(candidate, preparedTraining, i, candidates.length, "训练"), train = evaluation.summary;
      const row = { ...candidate, train, score: searchScore(train, options.objective), validation: null, riskEffect: { train: evaluation.effect, validation: null } };
      if (i === 0 && options.riskMode === "current") baseline = row;
      const group = groups.find(item => item.key === candidate.riskGroup); if (group) group.tested++;
      const reasons = [];
      if (train.closedTrades < options.minimumTrades) reasons.push("trades");
      if (options.maximumDrawdown !== null && train.maxDrawdown > options.maximumDrawdown) reasons.push("drawdown");
      if (reasons.length) { excluded[reasons[0]]++; rejected.push({ ...row, rejectionReasons: reasons }); }
      else { ranked.push(row); if (group) group.eligible++; }
      yield { processed: i + 1, total: candidates.length, stage: "训练", candidate: candidate.name };
    }
    const order = (a, b) => b.score - a.score || b.train.totalReturn - a.train.totalReturn || a.train.maxDrawdown - b.train.maxDrawdown || a.id.localeCompare(b.id);
    ranked.sort(order);
    const rows = [];
    for (const group of groups.length ? groups : [{ key: undefined }]) {
      const entries = ranked.filter(row => row.riskGroup === group.key);
      entries.forEach((row, i) => { row.rank = i + 1; });
      rows.push(...entries.slice(0, 20)); group.bestId = entries[0]?.id || null;
      entries.slice(20).forEach(row => rejected.push({ ...row, rejectionReasons: ["ranking"] }));
    }
    rows.sort(order);
    if (!baseline) {
      const original = { ...originals[0], id: "baseline-current", parentId: originals[0].id }, evaluation = yield* evaluateCandidate(original, preparedTraining, candidates.length, candidates.length, "起始策略");
      baseline = { ...original, train: evaluation.summary, score: searchScore(evaluation.summary, options.objective), validation: null, riskEffect: { train: evaluation.effect, validation: null } };
    }
    const validationRows = rows.includes(baseline) ? rows : [...rows, baseline];
    for (const [i, row] of validationRows.entries()) {
      const evaluation = yield* evaluateCandidate(row, preparedValidation, i, validationRows.length, "验证");
      row.validation = evaluation.summary; row.riskEffect.validation = evaluation.effect;
      yield { processed: i + 1, total: validationRows.length, stage: "验证", candidate: row.name };
    }
    return { version: 1, options, period, start, end, training, validation, tested: candidates.length, parameterCombinations: originals.length, riskCombinations: grid.length, eligible: ranked.length, excluded, rows, baseline, rejected, groups, skipped: available.skipped };
  }
  function runSearch(input) {
    const iterator = searchStrategies(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  function* batchStrategies({ bars, baseBars, cycleContext, strategy, saved = [], period = "day", start, end, objective = "balanced", includeReverse = false, referenceData, riskOptimization }) {
    if (typeof includeReverse !== "boolean") throw new Error("方向测试选项无效。");
    const options = normalizeSearch({ objective, depth: "quick" }), all = searchCandidates(normalizeStrategy(strategy, riskOptimization), saved, options, period, false, cycleContext?.basePeriod || period), available = availableCandidates(all, cycleContext?.basePeriod || period, referenceData), originals = available.rows, rows = [], directionSkipped = [];
    const prepared = prepareSimulation(validateMarket({ bars, period, start, end, baseBars, cycleContext }), referenceData);
    const riskOptions = riskOptimization == null ? null : normalizeRiskOptimization(riskOptimization);
    const candidates = originals.flatMap(candidate => {
      if (!includeReverse) return [candidate];
      const forward = { ...candidate, direction: "original", pairId: candidate.id, variant: candidate.variant + " · 原向" };
      if (!candidate.strategy.exit.conditions.length) {
        directionSkipped.push({ id: candidate.id, name: candidate.name, source: candidate.source, reason: "没有卖出条件，无法作为反向买入条件。" });
        return [forward];
      }
      const reversed = reverseStrategy(candidate.strategy); reversed.name = candidate.name.slice(0, 45) + " · 反向";
      return [forward, { ...candidate, id: candidate.id + "-reverse", direction: "reverse", pairId: candidate.id, originalName: candidate.name,
        name: reversed.name, variant: candidate.variant + " · 反向 · 买卖互换", strategy: reversed }];
    });
    const stage = includeReverse ? "正反向测试" : "批量回测";
    for (const [i, candidate] of candidates.entries()) {
      const iterator = riskOptions ? simulateOptimizedRisk(prepared, candidate.strategy, riskOptions) : simulateWithControls(prepared, candidate.strategy); let step;
      do {
        step = iterator.next();
        if (!step.done) yield { processed: i, total: candidates.length, stage: step.value.stage ? stage + " · " + step.value.stage : stage, candidate: candidate.name,
          bars: step.value.riskTotal ? null : step.value.processed, totalBars: step.value.riskTotal ? null : step.value.total, riskProcessed: step.value.riskProcessed, riskTotal: step.value.riskTotal };
      } while (!step.done);
      rows.push({ ...candidate, strategy: step.value.strategy, result: step.value, full: step.value.summary, score: searchScore(step.value.summary, objective) });
      yield { processed: i + 1, total: candidates.length, stage, candidate: candidate.name };
    }
    const baseline = rows.find(row => row.id === all[0].id) || null;
    rows.sort((a, b) => b.score - a.score || b.full.totalReturn - a.full.totalReturn || a.full.maxDrawdown - b.full.maxDrawdown || a.id.localeCompare(b.id));
    if (includeReverse) {
      const pairs = new Map();
      for (const row of rows) {
        if (!pairs.has(row.pairId)) pairs.set(row.pairId, []);
        pairs.get(row.pairId).push(row);
      }
      rows.splice(0, rows.length, ...[...pairs.values()].flatMap(pair => pair.sort((a, b) => Number(a.direction === "reverse") - Number(b.direction === "reverse"))));
    }
    return { version: 1, kind: "batch", options, period, start: start || bars[0].date, end: end || bars.at(-1).date, tested: candidates.length, rows, baseline, includeReverse, directionSkipped, skipped: available.skipped };
  }
  function runBatch(input) {
    const iterator = batchStrategies(input); let step;
    do { step = iterator.next(); } while (!step.done);
    return step.value;
  }
  function* compareStrategies({ bars, baseBars, cycleContext, candidates, period = "day", start, end, referenceData }) {
    if (!Array.isArray(candidates) || candidates.length < 2) throw new Error("请选择至少2个策略进行对比。");
    const ids = new Set();
    const selected = candidates.map(candidate => {
      if (!candidate || typeof candidate.id !== "string" || !candidate.id || ids.has(candidate.id)
        || typeof candidate.label !== "string" || !candidate.label.trim() || candidate.label.length > 120) throw new Error("对比策略名称或编号无效。");
      ids.add(candidate.id);
      return { id: candidate.id, label: candidate.label, strategy: normalizeStrategy(candidate.strategy) };
    });
    const rows = [], prepared = prepareSimulation(validateMarket({ bars, period, start, end, baseBars, cycleContext }), referenceData);
    for (const [i, candidate] of selected.entries()) {
      const iterator = simulateWithControls(prepared, candidate.strategy); let step;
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
  const api = { operators, templateNames, templateGroups, templateDescriptions, volumeEventNames, volumeDefaults, volumeStates, volumeExit, template, normalizeStrategy, reverseStrategy, catalog, usedKeys, collectSeries, adjacent, evaluate, simulate, runBacktest, computeSignalWindowStats, marketRange, windowBenchmark, windowPerformance, windowTradeCount, withoutExitControls, groupPeriod, higherPeriod, resolveStrategyParameters, referenceRequirements, referenceIssue,
    searchObjectives, searchDefaults, normalizeSearch, normalizeRiskOptimization, riskGrid, searchCandidates, searchScore, searchStrategies, runSearch, batchStrategies, runBatch, compareStrategies, runComparison };
  globalThis.KlineTradingEngine = api;
  if (typeof module !== "undefined") module.exports = api;
})();
