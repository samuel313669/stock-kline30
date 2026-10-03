/* Indicators use observed 30-minute bars, including history outside the viewport. */
(() => {
  "use strict";
  const overlayNames = { sma: "普通均线 MA", ema: "指数均线 EMA", wma: "加权均线 WMA", gmma: "顾比均线 GMMA", regression: "线性回归线", boll: "布林带 BOLL" };
  const subNames = { volume: "成交量 VOL", macd: "MACD (12,26,9)", kdj: "KDJ (9,3,3)", rsi: "RSI (14)", cci: "CCI (20)", wr: "威廉指标 W&R (14)", obv: "能量潮 OBV", atr: "真实波幅 ATR (14)", bias: "乖离率 BIAS (6,12,24)" };
  const colorNames = { previousClose: "全部与昨日收盘比较", firstHigh: "首根比昨收，其余比首根最高价", firstLow: "首根比昨收，其余比首根最低价" };
  const recordTypes = { high: { label: "新高", color: "#f16c89" }, low: { label: "新低", color: "#42c7ad" },
    volumeLow: { label: "地量", color: "#8d92ef" }, volumeHigh: { label: "天量", color: "#efad46" } };
  const recordOpacities = { 5: .08, 20: .14, 60: .21 };
  const dayTimes = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"];
  const colors = ["#e4bc61", "#69d5e5", "#b995ff", "#f394bb", "#92ca85", "#f5a567", "#82b7f5", "#d3df92"];
  const recordDefaults = () => ({ enabled: true, periods: [5, 20, 60], types: Object.keys(recordTypes) });
  const defaults = () => ({ overlays: [], periods: [5, 10, 20, 60], regressionPeriod: 20, subIndicator: "volume", colorMode: "previousClose", records: recordDefaults() });
  function normalizeRecords(value) {
    if (!value || typeof value.enabled !== "boolean" || !Array.isArray(value.periods)
      || value.periods.some(period => !Object.hasOwn(recordOpacities, period) || !Number.isInteger(period))
      || !Array.isArray(value.types) || value.types.some(type => !Object.hasOwn(recordTypes, type))) {
      throw new Error("日背景设置无效；周期可选5、20、60个交易日。");
    }
    return { enabled: value.enabled, periods: [...new Set(value.periods)].sort((a, b) => a - b), types: [...new Set(value.types)] };
  }
  function normalizeSettings(value) {
    if (!value || !Array.isArray(value.overlays) || value.overlays.some(key => !Object.hasOwn(overlayNames, key))
      || !Array.isArray(value.periods) || !value.periods.length || value.periods.length > 8
      || value.periods.some(period => !Number.isInteger(period) || period < 1 || period > 250)
      || !Number.isInteger(value.regressionPeriod) || value.regressionPeriod < 2 || value.regressionPeriod > 250
      || !Object.hasOwn(subNames, value.subIndicator) || !Object.hasOwn(colorNames, value.colorMode)) {
      throw new Error("图表指标设置无效；均线周期须为1—250的整数（最多8条），回归周期须为2—250的整数。");
    }
    return { overlays: [...new Set(value.overlays)], periods: [...new Set(value.periods)].sort((a, b) => a - b),
      regressionPeriod: value.regressionPeriod, subIndicator: value.subIndicator, colorMode: value.colorMode,
      records: normalizeRecords(value.records === undefined ? recordDefaults() : value.records) };
  }
  const finite = Number.isFinite;
  function checkPeriod(period, minimum = 1) {
    if (!Number.isInteger(period) || period < minimum || period > 250) throw new RangeError("指标周期无效。");
  }
  function rolling(values, period, calculation) {
    checkPeriod(period);
    const result = Array(values.length).fill(null);
    let valid = 0;
    for (let i = 0; i < values.length; i++) {
      valid = finite(values[i]) ? valid + 1 : 0;
      if (valid >= period) result[i] = calculation(values.slice(i - period + 1, i + 1));
    }
    return result;
  }
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  // A daily annotation is available only after all eight observed bars exist.
  // An incomplete day invalidates lookbacks containing it instead of being skipped.
  function dailyRecords(bars, rawSettings = recordDefaults()) {
    const settings = normalizeRecords(rawSettings), result = new Map();
    if (!settings.enabled || !settings.periods.length || !settings.types.length) return result;
    const grouped = new Map();
    for (const bar of bars) {
      if (typeof bar.date !== "string") continue;
      if (!grouped.has(bar.date)) grouped.set(bar.date, []);
      grouped.get(bar.date).push(bar);
    }
    const days = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => {
      const times = new Set(rows.map(row => row.time));
      const complete = rows.length === 8 && dayTimes.every(time => times.has(time))
        && rows.every(row => [row.h, row.l, row.c, row.v].every(finite) && row.h >= row.l && row.v >= 0);
      return { date, complete, high: complete ? Math.max(...rows.map(row => row.h)) : null,
        low: complete ? Math.min(...rows.map(row => row.l)) : null,
        volume: complete ? rows.reduce((sum, row) => sum + row.v, 0) : null };
    });
    days.forEach((day, i) => {
      if (!day.complete) return;
      const triggers = Object.fromEntries(settings.types.map(type => [type, []]));
      for (const period of settings.periods) {
        if (i < period) continue;
        const history = days.slice(i - period, i);
        if (history.some(row => !row.complete)) continue;
        const hits = { high: day.high > Math.max(...history.map(row => row.high)),
          low: day.low < Math.min(...history.map(row => row.low)),
          volumeLow: day.volume < Math.min(...history.map(row => row.volume)),
          volumeHigh: day.volume > Math.max(...history.map(row => row.volume)) };
        for (const type of settings.types) if (hits[type]) triggers[type].push(period);
      }
      if (Object.values(triggers).some(periods => periods.length)) result.set(day.date, triggers);
    });
    return result;
  }
  const sma = (values, period) => rolling(values, period, mean);
  const wma = (values, period) => rolling(values, period, window =>
    window.reduce((sum, value, i) => sum + value * (i + 1), 0) / (period * (period + 1) / 2));
  function bias(values, period) {
    return sma(values, period).map((average, i) => finite(average) && average !== 0 ? (values[i] / average - 1) * 100 : null);
  }
  function atr(bars, period = 14) {
    checkPeriod(period);
    let average = null, sum = 0, count = 0;
    return bars.map((bar, i) => {
      if (![bar.h, bar.l, bar.c].every(finite)) { average = null; sum = count = 0; return null; }
      const previous = i ? bars[i - 1].c : bar.previousClose;
      const range = Math.max(bar.h - bar.l, finite(previous) ? Math.abs(bar.h - previous) : 0, finite(previous) ? Math.abs(bar.l - previous) : 0);
      if (average === null) {
        sum += range;
        if (++count < period) return null;
        average = sum / period;
      } else average = (average * (period - 1) + range) / period;
      return average;
    });
  }
  function ema(values, period) {
    checkPeriod(period);
    const result = Array(values.length).fill(null), seed = [];
    const alpha = 2 / (period + 1);
    let previous = null;
    values.forEach((value, i) => {
      if (!finite(value)) { seed.length = 0; previous = null; return; }
      if (previous === null) {
        seed.push(value);
        if (seed.length < period) return;
        previous = mean(seed);
      } else previous += alpha * (value - previous);
      result[i] = previous;
    });
    return result;
  }
  function regression(values, period) {
    checkPeriod(period, 2);
    const center = (period - 1) / 2, denominator = period * (period * period - 1) / 12;
    return rolling(values, period, window => {
      const average = mean(window);
      const slope = window.reduce((sum, value, i) => sum + (i - center) * (value - average), 0) / denominator;
      return average + slope * center;
    });
  }
  function boll(values, period = 20) {
    const middle = sma(values, period);
    const deviation = rolling(values, period, window => {
      const average = mean(window);
      return Math.sqrt(mean(window.map(value => (value - average) ** 2)));
    });
    return { middle, upper: middle.map((value, i) => value === null ? null : value + 2 * deviation[i]),
      lower: middle.map((value, i) => value === null ? null : value - 2 * deviation[i]) };
  }
  function macd(values) {
    const fast = ema(values, 12), slow = ema(values, 26);
    const dif = fast.map((value, i) => finite(value) && finite(slow[i]) ? value - slow[i] : null);
    const dea = ema(dif, 9);
    return { dif, dea, histogram: dif.map((value, i) => finite(value) && finite(dea[i]) ? 2 * (value - dea[i]) : null) };
  }
  function kdj(bars) {
    const k = Array(bars.length).fill(null), d = [...k], j = [...k];
    let previousK = 50, previousD = 50, valid = 0;
    bars.forEach((bar, i) => {
      if (![bar.h, bar.l, bar.c].every(finite)) { valid = 0; previousK = previousD = 50; return; }
      if (++valid < 9) return;
      const window = bars.slice(i - 8, i + 1), high = Math.max(...window.map(row => row.h)), low = Math.min(...window.map(row => row.l));
      const rsv = high === low ? 50 : (bar.c - low) / (high - low) * 100;
      k[i] = previousK = (2 * previousK + rsv) / 3;
      d[i] = previousD = (2 * previousD + previousK) / 3;
      j[i] = 3 * k[i] - 2 * d[i];
    });
    return { k, d, j };
  }
  function rsi(values, period = 14) {
    checkPeriod(period);
    const result = Array(values.length).fill(null);
    let previous = null, count = 0, gain = 0, loss = 0;
    values.forEach((value, i) => {
      if (!finite(value)) { previous = null; count = 0; gain = loss = 0; return; }
      if (previous === null) { previous = value; return; }
      const change = value - previous; previous = value;
      if (count < period) {
        gain += Math.max(0, change); loss += Math.max(0, -change);
        if (++count < period) return;
        gain /= period; loss /= period;
      } else {
        gain = (gain * (period - 1) + Math.max(0, change)) / period;
        loss = (loss * (period - 1) + Math.max(0, -change)) / period;
      }
      result[i] = gain + loss === 0 ? 50 : gain / (gain + loss) * 100;
    });
    return result;
  }
  function cci(bars, period = 20) {
    const typical = bars.map(bar => [bar.h, bar.l, bar.c].every(finite) ? (bar.h + bar.l + bar.c) / 3 : null);
    return rolling(typical, period, window => {
      // Center before averaging so a constant decimal price has exactly zero deviation.
      const offsets = window.map(value => value - window[0]);
      const average = mean(offsets), deviation = mean(offsets.map(value => Math.abs(value - average)));
      return deviation === 0 ? 0 : (offsets.at(-1) - average) / (.015 * deviation);
    });
  }
  function williams(bars, period = 14) {
    checkPeriod(period);
    const result = Array(bars.length).fill(null);
    let valid = 0;
    bars.forEach((bar, i) => {
      if (![bar.h, bar.l, bar.c].every(finite)) { valid = 0; return; }
      if (++valid < period) return;
      const window = bars.slice(i - period + 1, i + 1), high = Math.max(...window.map(row => row.h)), low = Math.min(...window.map(row => row.l));
      result[i] = high === low ? -50 : (bar.c - high) / (high - low) * 100;
    });
    return result;
  }
  function obv(bars) {
    let previous = null, total = 0;
    return bars.map(bar => {
      if (!finite(bar.c) || !finite(bar.v)) { previous = null; total = 0; return null; }
      if (previous !== null) total += Math.sign(bar.c - previous) * bar.v;
      previous = bar.c;
      return total;
    });
  }
  function colorReferences(bars, mode) {
    if (!Object.hasOwn(colorNames, mode)) throw new Error("K线配色模式无效。");
    const firstBars = new Map(bars.filter(bar => bar.time === "10:00").map(bar => [bar.date, bar]));
    return bars.map(bar => {
      const useClose = mode === "previousClose" || bar.time === "10:00";
      const first = firstBars.get(bar.date);
      const value = useClose ? bar.previousClose : first?.[mode === "firstHigh" ? "h" : "l"];
      return { value: finite(value) && value > 0 ? value : null,
        label: useClose ? "昨收" : mode === "firstHigh" ? "首根最高" : "首根最低", kind: useClose ? "previousClose" : mode };
    });
  }
  function calculate(bars, rawSettings) {
    const settings = normalizeSettings(rawSettings), closes = bars.map(bar => bar.c), overlays = [];
    const series = (key, label, values, color) => ({ key, label, values, color });
    for (const kind of settings.overlays) {
      if (["sma", "ema", "wma"].includes(kind)) settings.periods.forEach((period, i) => overlays.push(series(kind + period,
        { sma: "MA", ema: "EMA", wma: "WMA" }[kind] + period, { sma, ema, wma }[kind](closes, period), colors[i])));
      if (kind === "gmma") {
        [3, 5, 8, 10, 12, 15].forEach(period => overlays.push(series("gmmaShort" + period, "顾比短" + period, ema(closes, period), "#69d5e5")));
        [30, 35, 40, 45, 50, 60].forEach(period => overlays.push(series("gmmaLong" + period, "顾比长" + period, ema(closes, period), "#efa43b")));
      }
      if (kind === "regression") overlays.push(series("regression", "回归" + settings.regressionPeriod, regression(closes, settings.regressionPeriod), "#92ca85"));
      if (kind === "boll") {
        const bands = boll(closes);
        for (const [key, label, color] of [["middle", "BOLL中", "#e4bc61"], ["upper", "BOLL上", "#b995ff"], ["lower", "BOLL下", "#82b7f5"]]) overlays.push(series("boll" + key, label, bands[key], color));
      }
    }
    const sub = { id: settings.subIndicator, name: subNames[settings.subIndicator], lines: [], histogram: null, references: [], bounds: null };
    if (sub.id === "macd") {
      const values = macd(closes); sub.histogram = values.histogram; sub.references = [0];
      sub.lines = [series("dif", "DIF", values.dif, colors[0]), series("dea", "DEA", values.dea, colors[2])];
    } else if (sub.id === "kdj") {
      const values = kdj(bars); sub.references = [20, 80];
      sub.lines = [series("k", "K", values.k, colors[0]), series("d", "D", values.d, colors[1]), series("j", "J", values.j, colors[2])];
    } else if (sub.id === "rsi") {
      sub.lines = [series("rsi", "RSI14", rsi(closes), colors[2])]; sub.references = [30, 70]; sub.bounds = [0, 100];
    } else if (sub.id === "cci") {
      sub.lines = [series("cci", "CCI20", cci(bars), colors[0])]; sub.references = [-100, 0, 100];
    } else if (sub.id === "wr") {
      sub.lines = [series("wr", "W&R14", williams(bars), colors[1])]; sub.references = [-80, -20]; sub.bounds = [-100, 0];
    } else if (sub.id === "obv") {
      sub.lines = [series("obv", "OBV", obv(bars), colors[0])]; sub.references = [0];
    } else if (sub.id === "atr") {
      sub.lines = [series("atr", "ATR14", atr(bars), colors[0])];
    } else if (sub.id === "bias") {
      sub.lines = [6, 12, 24].map((period, i) => series("bias" + period, "BIAS" + period, bias(closes, period), colors[i])); sub.references = [0];
    }
    return { overlays, sub, references: colorReferences(bars, settings.colorMode), records: dailyRecords(bars, settings.records) };
  }
  const api = { overlayNames, subNames, colorNames, recordTypes, recordOpacities, defaults, normalizeSettings, dailyRecords, sma, ema, wma, regression, boll, macd, kdj, rsi, cci, williams, obv, atr, bias, colorReferences, calculate };
  if (typeof window !== "undefined") window.KlineIndicators = api;
  if (typeof module !== "undefined") module.exports = api;
})();
