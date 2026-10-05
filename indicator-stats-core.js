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
    add("regression", `双回归 (${p.regression.period}/${p.regression.period2})`, "均线与趋势", "短周期回归值高于长周期为多头，低于为空头；须为不同周期。", crossed);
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
    return { metrics: result, parameters: p, period, lookbacks: [...new Set(lookbacks)].sort((a, b) => a - b) };
  }
  function adjacent(bars, index, period) {
    if (!index) return false;
    if (bars[index].adjacent !== undefined) return bars[index].adjacent;
    if (["day", "week", "month"].includes(period)) return true;
    const times = [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, j) => start + (j + 1) * Number(period)));
    const minute = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const previous = times.indexOf(minute(bars[index - 1].time)), current = times.indexOf(minute(bars[index].time));
    return bars[index - 1].date === bars[index].date ? previous >= 0 && current === previous + 1 : previous === times.length - 1 && current === 0;
  }
  function calculate({ bars = [], parameters: raw = {}, period = "day", lookbacks = [5, 20, 60], metricIds = null, detailsAt = null }) {
    const description = catalog(raw, period, lookbacks), p = description.parameters;
    const metrics = description.metrics.filter(row => !metricIds || metricIds.includes(row.id));
    const wanted = new Set(metrics.map(row => row.id)), states = {}, values = {}, closes = bars.map(bar => bar.c), memo = new Map();
    const cached = (key, create) => { if (!memo.has(key)) memo.set(key, create()); return memo.get(key); };
    const line = (kind, n) => cached(`${kind}:${n}`, () => kind === "vwma" ? indicators.vwma(bars, n) : indicators[kind](closes, n));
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
      const short = [...new Set(p.gmma.short)].map(n => line("ema", n)), long = [...new Set(p.gmma.long)].map(n => line("ema", n));
      const codes = new Uint16Array(bars.length);
      for (let index = 0; index < bars.length; index++) {
        if (![...short, ...long].every(data => Number.isFinite(data[index]))) continue;
        const a = short.map(data => data[index]), b = long.map(data => data[index]);
        codes[index] = bits.ready | (Math.min(...a) > Math.max(...b) ? bits.bull : Math.max(...a) < Math.min(...b) ? bits.bear : bits.neutral);
      }
      save("gmma", codes, Object.fromEntries([...new Set([...p.gmma.short, ...p.gmma.long])].map(n => [`EMA${n}`, line("ema", n)])));
    }
    if (wanted.has("regression")) {
      const ns = [...new Set([p.regression.period, p.regression.period2])].sort((a, b) => a - b);
      if (ns.length > 1) compare("regression", indicators.regression(closes, ns[0]), indicators.regression(closes, ns[1]), [`回归${ns[0]}`, `回归${ns[1]}`], null, true);
      else save("regression", new Uint16Array(bars.length), {});
    }
    if (wanted.has("bbi")) compare("bbi", closes, indicators.bbi(closes, p.bbi.periods), ["收盘", "BBI"], null, true);
    for (const kind of ["boll", "donchian"]) if (wanted.has(kind)) compare(kind, closes, indicators[kind](kind === "boll" ? closes : bars, p[kind].period).middle, ["收盘", "中轨"], null, true);
    if (wanted.has("macd")) { const data = indicators.macd(closes, p.macd.fast, p.macd.slow, p.macd.signal); compare("macd", data.dif, data.dea, ["DIF", "DEA"], null, true); }
    if (wanted.has("kdj")) { const data = indicators.kdj(bars, p.kdj.period, p.kdj.k, p.kdj.d); compare("kdj", data.k, data.d, ["K", "D"], [20, 80], true); }
    if (wanted.has("dmi")) { const data = indicators.dmi(bars, p.dmi.period); compare("dmi", data.pdi, data.mdi, ["+DI", "−DI"], null, true); }
    if (wanted.has("obv")) { const data = indicators.obv(bars); compare("obv", data, indicators.sma(data, p.obv.signal), ["OBV", "均线"], null, true); }
    for (const kind of ["roc", "mtm", "psy"]) if (wanted.has(kind)) {
      const data = indicators[kind](closes, p[kind].period);
      compare(kind, data, indicators.sma(data, p[kind].signal), [kind.toUpperCase(), "信号线"], kind === "psy" ? [25, 75] : null, true);
    }
    if (wanted.has("trix")) { const data = indicators.trix(closes, p.trix.period, p.trix.signal); compare("trix", data.trix, data.signal, ["TRIX", "信号线"], null, true); }
    for (const n of [...new Set(p.rsi.periods)]) if (wanted.has(`rsi:${n}`)) centered(`rsi:${n}`, indicators.rsi(closes, n), 50, [30, 70]);
    for (const n of [...new Set(p.wr.periods)]) if (wanted.has(`wr:${n}`)) centered(`wr:${n}`, indicators.williams(bars, n), -50, [-80, -20]);
    if (wanted.has("cci")) centered("cci", indicators.cci(bars, p.cci.period), 0, [-100, 100]);
    if (wanted.has("mfi")) centered("mfi", indicators.mfi(bars, p.mfi.period), 50, [20, 80]);
    if (wanted.has("cmf")) centered("cmf", indicators.cmf(bars, p.cmf.period), 0);
    for (const kind of ["bias", "rangeReturn"]) for (const n of [...new Set(p[kind].periods)]) if (wanted.has(`${kind}:${n}`)) centered(`${kind}:${n}`, indicators[kind === "bias" ? "bias" : "roc"](closes, n), 0);
    for (const n of description.lookbacks) if (wanted.has(`record:${n}`)) {
      const codes = new Uint16Array(bars.length);
      // Monotone queues keep all-window price/volume records linear in history length.
      const queues = [[], [], [], []], heads = [0, 0, 0, 0], fields = ["h", "l", "v", "v"], highest = [true, false, true, false];
      let valid = 0;
      for (let index = 0; index < bars.length; index++) {
        const bar = bars[index], good = [bar.h, bar.l, bar.c, bar.v].every(Number.isFinite) && bar.h >= bar.l && bar.v >= 0;
        if (good && valid >= n) {
          let code = bits.ready;
          for (let j = 0; j < 4; j++) {
            while (heads[j] < queues[j].length && queues[j][heads[j]] < index - n) heads[j]++;
            const extreme = bars[queues[j][heads[j]]][fields[j]], value = bar[fields[j]];
            if (highest[j] ? value > extreme : value < extreme) code |= [bits.high, bits.low, bits.volumeHigh, bits.volumeLow][j];
          }
          codes[index] = code;
        }
        if (!good) { valid = 0; queues.forEach(queue => queue.length = 0); heads.fill(0); continue; }
        valid++;
        for (let j = 0; j < 4; j++) {
          const queue = queues[j];
          while (queue.length > heads[j] && (highest[j] ? bars[queue.at(-1)][fields[j]] <= bar[fields[j]] : bars[queue.at(-1)][fields[j]] >= bar[fields[j]])) queue.pop();
          queue.push(index);
        }
      }
      const from = Math.max(0, detailIndex - n), previous = bars.slice(from, detailIndex), complete = previous.length === n && previous.every(bar => [bar.h, bar.l, bar.v].every(Number.isFinite) && bar.h >= bar.l && bar.v >= 0);
      save(`record:${n}`, codes, { 最高价: bars.map(bar => bar.h), 最低价: bars.map(bar => bar.l), 成交量: bars.map(bar => bar.v),
        此前最高: Array(bars.length).fill(complete ? Math.max(...previous.map(bar => bar.h)) : null), 此前最低: Array(bars.length).fill(complete ? Math.min(...previous.map(bar => bar.l)) : null),
        此前天量: Array(bars.length).fill(complete ? Math.max(...previous.map(bar => bar.v)) : null), 此前地量: Array(bars.length).fill(complete ? Math.min(...previous.map(bar => bar.v)) : null) });
    }
    return { ...description, metrics, states, values };
  }
  const api = { bits, labels, lookbackChoices, catalog, calculate, adjacent };
  globalThis.KlineIndicatorStats = api;
  if (typeof module !== "undefined") module.exports = api;
})();
