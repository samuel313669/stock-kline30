/* Shared, headless breadth calculations. Prices and indicator formulas come from the chart engine. */
(() => {
  "use strict";
  const indicators = typeof module !== "undefined" ? require("./chart-indicators.js") : globalThis.KlineIndicators;
  const parameters = typeof module !== "undefined" ? require("./indicator-parameters.js") : globalThis.KlineIndicatorParameters;
  const bits = { ready: 1, bull: 2, bear: 4, neutral: 8, crossReady: 16, golden: 32, dead: 64,
    overbought: 128, oversold: 256, high: 512, low: 1024, volumeHigh: 2048, volumeLow: 4096 };
  const labels = { bull: "多头", bear: "空头", neutral: "中性", golden: "金叉", dead: "死叉",
    overbought: "超买", oversold: "超卖", high: "新高", low: "新低", volumeHigh: "天量", volumeLow: "地量" };
  const lookbackChoices = [3, 5, 10, 20, 30, 60, 120, 240];
  const averages = ["sma", "ema", "wma", "hma", "dema", "tema", "vwma"];
  function settingsFor(raw = {}) {
    return indicators.normalizeSettings({ ...indicators.defaults(), ...raw });
  }
  function catalog(raw = {}, period = "day", lookbacks = [5, 20, 60]) {
    if (!Object.hasOwn(parameters.periodNames, period)) throw new Error("请选择有效的K线周期。");
    if (!Array.isArray(lookbacks) || !lookbacks.length || lookbacks.some(n => !lookbackChoices.includes(n))) throw new Error("新高新低窗口须选择3、5、10、20、30、60、120、240根。");
    const settings = settingsFor(raw), p = parameters.resolveParameters(settings, period), result = [];
    const direction = ["bull", "bear", "neutral"], crossed = [...direction, "golden", "dead"];
    const add = (id, name, group, rule, states = direction) => result.push({ id, name, group, rule, states });
    for (const kind of averages) {
      const periods = p[kind === "vwma" ? "vwma" : "ma"].periods;
      add(kind, `${kind === "sma" ? "MA" : kind.toUpperCase()} (${periods.join("/")})`, "均线与趋势", "短到长严格递减为多头，递增为空头；至少两条不同周期线。交叉比较最短与最长周期。", crossed);
    }
    add("gmma", `GMMA (${p.gmma.short.join("/")} · ${p.gmma.long.join("/")})`, "均线与趋势", "全部短期线高于全部长期线为多头，全部低于为空头。");
    add("regression", `双回归 (${p.regression.period}/${p.regression.period2})`, "均线与趋势", "短周期回归值高于长周期为多头，低于为空头；同周期按第一、第二条比较，周期和实际来源相同才合并。", crossed);
    add("bbi", `BBI (${p.bbi.periods.join("/")})`, "均线与趋势", "收盘价高于BBI为多头，低于为空头。", crossed);
    for (const kind of ["boll", "donchian"]) add(kind, `${kind === "boll" ? "BOLL" : "DC"} (${p[kind].period})`, "价格通道", "收盘价高于中轨为多头，低于为空头。", crossed);
    add("macd", `MACD (${p.macd.fast}/${p.macd.slow}/${p.macd.signal})`, "交叉与动量", "DIF高于DEA为多头，低于为空头。", crossed);
    add("kdj", `KDJ (${p.kdj.period}/${p.kdj.k}/${p.kdj.d})`, "交叉与动量", "K高于D为多头，低于为空头；K≥80超买，K≤20超卖。", [...crossed, "overbought", "oversold"]);
    add("dmi", `DMI (${p.dmi.period})`, "交叉与动量", "+DI高于−DI为多头，低于为空头。", crossed);
    add("obv", `OBV / MA${p.obv.signal}`, "成交量与资金", "OBV高于均线为多头，低于为空头。", crossed);
    for (const kind of ["roc", "mtm", "trix", "psy"]) add(kind, `${kind.toUpperCase()} (${p[kind].period}/${p[kind].signal})`, "交叉与动量", "主线高于信号线为多头，低于为空头。" + (kind === "psy" ? "PSY≥75超买，≤25超卖。" : ""), kind === "psy" ? [...crossed, "overbought", "oversold"] : crossed);
    for (const [kind, name, center, low, high] of [["rsi", "RSI", 50, 30, 70], ["wr", "W&R", -50, -80, -20]]) {
      for (const n of [...new Set(p[kind].periods)]) add(`${kind}:${n}`, `${name} (${n})`, "摆动与强弱", `高于${center}为多头，低于为空头；≥${high}超买，≤${low}超卖。`, [...direction, "overbought", "oversold"]);
    }
    add("cci", `CCI (${p.cci.period})`, "摆动与强弱", "高于0为多头，低于为空头；≥100超买，≤−100超卖。", [...direction, "overbought", "oversold"]);
    add("mfi", `MFI (${p.mfi.period})`, "成交量与资金", "高于50为多头，低于为空头；≥80超买，≤20超卖。", [...direction, "overbought", "oversold"]);
    add("cmf", `CMF (${p.cmf.period})`, "成交量与资金", "高于0为多头，低于为空头。");
    for (const kind of ["bias", "rangeReturn"]) for (const n of [...new Set(p[kind].periods)]) add(`${kind}:${n}`, `${kind === "bias" ? "BIAS" : "区间涨幅"} (${n}根)`, "摆动与强弱", "高于0为多头，低于为空头。");
    for (const n of [...new Set(lookbacks)].sort((a, b) => a - b)) add(`record:${n}`, `${n}根新高新低 / 量能`, "新高新低与量能", `严格突破此前${n}根完整有效K线，不包含当前K线；价格用最高/最低，量能用成交量。`, ["high", "low", "volumeHigh", "volumeLow"]);
    for (const row of result) {
      const kind = row.id.split(":")[0], source = kind === "record" ? "新高：" + parameters.priceSummary(settings, "recordHigh") + " / 新低：" + parameters.priceSummary(settings, "recordLow") : parameters.priceSummary(settings, kind);
      row.priceSource = source;
      if (source) { row.name += " · " + source; row.rule += " 生效价格：" + source + "。高低价输入倒置的样本留空。"; }
    }
    return { metrics: result, priceSources: settings.priceSources, parameters: p, period, lookbacks: [...new Set(lookbacks)].sort((a, b) => a - b) };
  }
  function adjacent(bars, index, period) {
    if (!index) return false;
    if (bars[index].adjacent !== undefined) return bars[index].adjacent;
    if (["day", "week", "month", "cycle"].includes(period)) return true;
    const times = [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, j) => start + (j + 1) * Number(period)));
    const minute = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const previous = times.indexOf(minute(bars[index - 1].time)), current = times.indexOf(minute(bars[index].time));
    return bars[index - 1].date === bars[index].date ? previous >= 0 && current === previous + 1 : previous === times.length - 1 && current === 0;
  }
  function calculate({ bars = [], parameters: raw = {}, period = "day", lookbacks = [5, 20, 60], metricIds = null, detailsAt = null }) {
    const description = catalog(raw, period, lookbacks), p = description.parameters;
    const metrics = description.metrics.filter(row => !metricIds || metricIds.includes(row.id));
    const wanted = new Set(metrics.map(row => row.id)), states = {}, values = {}, settings = settingsFor(raw), memo = new Map();
    const input = kind => cached("input:" + kind, () => parameters.priceBars(bars, settings, kind));
    const prices = kind => input(kind).map(bar => bar.c);
    const cached = (key, create) => { if (!memo.has(key)) memo.set(key, create()); return memo.get(key); };
    const line = (kind, n, group = kind) => cached(`${group}:${kind}:${n}`, () => kind === "vwma" ? indicators.vwma(input(group), n) : indicators[kind](prices(group), n));
    const detailIndex = detailsAt === null ? bars.length - 1 : detailsAt;
    const save = (id, codes, lines) => {
      states[id] = codes;
      values[id] = Object.fromEntries(Object.entries(lines).map(([label, data]) => [label, Number.isFinite(data[detailIndex]) ? data[detailIndex] : null]));
    };
    const compare = (id, left, right, names, zone = null, crossed = false) => {
      const codes = new Uint16Array(bars.length), lines = { [names[0]]: left, [names[1]]: right };
      for (let index = 0; index < bars.length; index++) {
        const a = left[index], b = right[index];
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        let code = bits.ready | (a > b ? bits.bull : a < b ? bits.bear : bits.neutral);
        if (zone) { if (a >= zone[1]) code |= bits.overbought; if (a <= zone[0]) code |= bits.oversold; }
        if (crossed && adjacent(bars, index, period) && Number.isFinite(left[index - 1]) && Number.isFinite(right[index - 1])) {
          code |= bits.crossReady;
          if (left[index - 1] <= right[index - 1] && a > b) code |= bits.golden;
          if (left[index - 1] >= right[index - 1] && a < b) code |= bits.dead;
        }
        codes[index] = code;
      }
      save(id, codes, lines);
    };
    const centered = (id, data, center, zone = null) => compare(id, data, Array(bars.length).fill(center), ["指标值", "中轴"], zone);
    for (const kind of averages) if (wanted.has(kind)) {
      const ns = [...new Set(p[kind === "vwma" ? "vwma" : "ma"].periods)].sort((a, b) => a - b), lines = ns.map(n => line(kind, n));
      const codes = new Uint16Array(bars.length);
      if (lines.length >= 2) {
        compare(kind, lines[0], lines.at(-1), ["最短周期", "最长周期"], null, true);
        for (let index = 0; index < bars.length; index++) {
          if (!lines.every(data => Number.isFinite(data[index]))) continue;
          const bull = lines.slice(1).every((data, j) => lines[j][index] > data[index]), bear = lines.slice(1).every((data, j) => lines[j][index] < data[index]);
          codes[index] = bits.ready | (bull ? bits.bull : bear ? bits.bear : bits.neutral) | (states[kind][index] & (bits.crossReady | bits.golden | bits.dead));
        }
      }
      save(kind, codes, Object.fromEntries(ns.map((n, j) => [`${kind.toUpperCase()}${n}`, lines[j]])));
    }
    if (wanted.has("gmma")) {
      const short = [...new Set(p.gmma.short)].map(n => line("ema", n, "gmma")), long = [...new Set(p.gmma.long)].map(n => line("ema", n, "gmma"));
      const codes = new Uint16Array(bars.length);
      for (let index = 0; index < bars.length; index++) {
        if (![...short, ...long].every(data => Number.isFinite(data[index]))) continue;
        const a = short.map(data => data[index]), b = long.map(data => data[index]);
        codes[index] = bits.ready | (Math.min(...a) > Math.max(...b) ? bits.bull : Math.max(...a) < Math.min(...b) ? bits.bear : bits.neutral);
      }
      save("gmma", codes, Object.fromEntries([...new Set([...p.gmma.short, ...p.gmma.long])].map(n => [`EMA${n}`, line("ema", n, "gmma")])));
    }
    if (wanted.has("regression")) {
      const rows = parameters.regressionLines(settings, p);
      if (rows.length > 1) compare("regression", ...rows.map(row => indicators.regression(parameters.priceValues(bars, settings, "regression", row.role), row.period)), rows.map(row => `回归${row.period} · ${parameters.priceNames[row.source]}`), null, true);
      else save("regression", new Uint16Array(bars.length), {});
    }
    if (wanted.has("bbi")) compare("bbi", prices("bbi"), indicators.bbi(prices("bbi"), p.bbi.periods), [parameters.priceNames[parameters.resolvePriceSource(settings, "bbi")], "BBI"], null, true);
    for (const kind of ["boll", "donchian"]) if (wanted.has(kind)) compare(kind, prices(kind), indicators[kind](kind === "boll" ? prices(kind) : input(kind), p[kind].period).middle, [parameters.priceNames[parameters.resolvePriceSource(settings, kind)], "中轨"], null, true);
    if (wanted.has("macd")) { const data = indicators.macd(prices("macd"), p.macd.fast, p.macd.slow, p.macd.signal); compare("macd", data.dif, data.dea, ["DIF", "DEA"], null, true); }
    if (wanted.has("kdj")) { const data = indicators.kdj(input("kdj"), p.kdj.period, p.kdj.k, p.kdj.d); compare("kdj", data.k, data.d, ["K", "D"], [20, 80], true); }
    if (wanted.has("dmi")) { const data = indicators.dmi(input("dmi"), p.dmi.period); compare("dmi", data.pdi, data.mdi, ["+DI", "−DI"], null, true); }
    if (wanted.has("obv")) { const data = indicators.obv(input("obv")); compare("obv", data, indicators.sma(data, p.obv.signal), ["OBV", "均线"], null, true); }
    for (const kind of ["roc", "mtm", "psy"]) if (wanted.has(kind)) {
      const data = indicators[kind](prices(kind), p[kind].period);
      compare(kind, data, indicators.sma(data, p[kind].signal), [kind.toUpperCase(), "信号线"], kind === "psy" ? [25, 75] : null, true);
    }
    if (wanted.has("trix")) { const data = indicators.trix(prices("trix"), p.trix.period, p.trix.signal); compare("trix", data.trix, data.signal, ["TRIX", "信号线"], null, true); }
    for (const n of [...new Set(p.rsi.periods)]) if (wanted.has(`rsi:${n}`)) centered(`rsi:${n}`, indicators.rsi(prices("rsi"), n), 50, [30, 70]);
    for (const n of [...new Set(p.wr.periods)]) if (wanted.has(`wr:${n}`)) centered(`wr:${n}`, indicators.williams(input("wr"), n), -50, [-80, -20]);
    if (wanted.has("cci")) centered("cci", indicators.cci(input("cci"), p.cci.period), 0, [-100, 100]);
    if (wanted.has("mfi")) centered("mfi", indicators.mfi(input("mfi"), p.mfi.period), 50, [20, 80]);
    if (wanted.has("cmf")) centered("cmf", indicators.cmf(input("cmf"), p.cmf.period), 0);
    for (const kind of ["bias", "rangeReturn"]) for (const n of [...new Set(p[kind].periods)]) if (wanted.has(`${kind}:${n}`)) centered(`${kind}:${n}`, indicators[kind === "bias" ? "bias" : "roc"](prices(kind), n), 0);
    for (const n of description.lookbacks) if (wanted.has(`record:${n}`)) {
      const codes = new Uint16Array(bars.length);
      // Each price record compares one selected source with its own earlier samples.
      const data = [parameters.priceValues(bars, settings, "recordHigh"), parameters.priceValues(bars, settings, "recordLow"), bars.map(bar => bar.v), bars.map(bar => bar.v)];
      const highest = [true, false, true, false], flags = [bits.high, bits.low, bits.volumeHigh, bits.volumeLow];
      const good = bars.map((bar, i) => [bar.h, bar.l, bar.c, bar.v].every(Number.isFinite) && bar.h >= bar.l && bar.v >= 0 && data.every(values => Number.isFinite(values[i])));
      const previous = data.map((values, j) => indicators.rollingExtreme(values.map((value, i) => good[i] && Number.isFinite(value) ? value : null), n, highest[j]));
      for (let index = 1; index < bars.length; index++) {
        if (!good[index] || previous.some(values => !Number.isFinite(values[index - 1]))) continue;
        let code = bits.ready;
        for (let j = 0; j < 4; j++) {
          const value = data[j][index], extreme = previous[j][index - 1];
          if (highest[j] ? value > extreme : value < extreme) code |= flags[j];
        }
        codes[index] = code;
      }
      const prior = j => Array(bars.length).fill(previous[j][detailIndex - 1] ?? null);
      save(`record:${n}`, codes, { 最高价: data[0], 最低价: data[1], 成交量: data[2],
        此前最高: prior(0), 此前最低: prior(1), 此前天量: prior(2), 此前地量: prior(3) });
    }
    return { ...description, metrics, states, values };
  }
  const api = { bits, labels, lookbackChoices, catalog, calculate, adjacent };
  globalThis.KlineIndicatorStats = api;
  if (typeof module !== "undefined") module.exports = api;
})();
