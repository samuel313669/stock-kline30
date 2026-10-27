/* Indicators use observed bars of the selected timeframe, including offscreen history. */
(() => {
  "use strict";
  const parameters = typeof module !== "undefined" ? require("./indicator-parameters.js") : globalThis.KlineIndicatorParameters;
  const overlayNames = { sma: "普通均线 MA", ema: "指数均线 EMA", wma: "加权均线 WMA", gmma: "顾比均线 GMMA", regression: "线性回归线", boll: "布林带 BOLL",
    bbi: "多空指标 BBI", hma: "赫尔均线 HMA", dema: "双重指数均线 DEMA", tema: "三重指数均线 TEMA", donchian: "唐奇安通道 DC", chipCost: "筹码成本线", vwma: "成交量加权均线 VWMA" };
  const subNames = { volume: "成交量 VOL", amount: "成交额 AMOUNT", macd: "MACD", kdj: "KDJ", rsi: "RSI", cci: "CCI", wr: "威廉指标 W&R", obv: "能量潮 OBV", atr: "真实波幅 ATR", bias: "乖离率 BIAS",
    dmi: "趋向指标 DMI", roc: "变动率 ROC", mtm: "动量 MTM", trix: "三重平滑 TRIX", mfi: "资金流量 MFI", cmf: "佳庆资金流 CMF", psy: "心理线 PSY", rangeReturn: "区间涨幅", changeAmplitude: "涨跌幅及振幅", bodyChange: "实体涨幅" };
  const overlayDescriptions = { sma: "按所设周期计算收盘均价。", ema: "按所设周期计算指数平滑均价。", wma: "近期收盘价权重更高，共用均线周期。",
    gmma: "短期与长期EMA组，观察不同周期的趋势。", regression: "两条可独立设置周期的滚动回归线，显示各窗口末端拟合价格。", boll: "所设周期均价及上下2倍标准差。",
    bbi: "四组MA的均值，显示为一条综合均线。", hma: "用加权均线组合减小滞后，共用均线周期。",
    dema: "单重与双重EMA组合，共用均线周期。", tema: "单重、双重、三重EMA组合，共用均线周期。", donchian: "所设周期此前最高、最低价及中轨，不含当前K线。",
    chipCost: "每日筹码分位与平均成本；分钟图使用前一交易日数据。", vwma: "收盘价按成交量加权，使用独立周期。" };
  const subDescriptions = { volume: "成交量及可编辑均量线，单位为股；量/均量使用最短周期，均量包含当前K线。", macd: "DIF、DEA与MACD柱；游标显示交叉、柱值转正转负及扩大缩小。", kdj: "K、D、J三条线，参考20/50/80；阈值状态以K线数值为准，J不裁切。",
    changeAmplitude: "按当前K线周期取截至当前的最近N根K线，默认N=1，各副图、各周期独立保存。日线计日，分钟线计根，周/月线计周/月，涨跌段计段。以区间首根原有前收为基准B：涨跌幅＝（当前收盘−B）÷B×100%，振幅＝（区间最高−区间最低）÷B×100%。分钟线以前一根收盘为基准，每日首个标准时段使用昨收；日线使用昨收，周/月线及涨跌段使用上一周期收盘。计算使用完整已加载行情，隐藏时段、缩放和平移只改变展示。历史不足N根、基准无效或所需行情缺失时留空；振幅要求区间高低价全部有效，涨跌段沿用完整性检查。红涨绿跌柱及黄色振幅线共用百分比纵轴；两序列独立选择绝对值>、≥、<、≤条件，旧设置沿用≥。两序列可分别配置Top开关、比例与绝对值最大／最小排名；涨跌幅默认涨跌分别排名，可切换合并绝对值排名并包含零值。先按当前窗口与已显示时段的原始有效样本排名，数量向上取整、边界并列全部保留，再与数值条件取交集。原始振幅小于绝对涨跌幅的柱位默认突出背景，可独立关闭，浮点相等不触发。过滤只影响绘制，游标保留原始值。",
    bodyChange: "实体涨幅＝（末根收盘价÷首根开盘价−1）×100%。使用当前周期实际存在的最近N根K线，包含当前柱；N默认1，可设1—12000，各副图槽位、各周期独立保存。使用同一复权口径的真实开收盘价，不随K线着色或价格来源改变。正值红柱、负值绿柱，保留零线；历史不足、开收盘价无效或必要因子缺失时留空，不补造行情。同周期、同N区间、同复权，比较实体涨幅与参考涨跌幅的带符号未舍入原值（如−2%大于−5%）；较大淡红、较小淡蓝，背景透明度18%，相等或任一值缺失无背景。参考涨跌幅以区间首根前收为基准：日线用昨收，分钟线用同日前一根收盘、每日首时段用昨收，周／月／涨跌段用上一周期收盘。参考缺失仍保留有效实体涨幅。图例和游标显示N、实际区间、参考值及比较结果，背景独立于主图背景开关。",
    amount: "通达信原始成交额及可编辑均额线，单位为元；分钟、周、月线按周期累计，不随价格复权。缺失时留空。",
    rsi: "可同时比较1—4个RSI周期，范围0—100，参考30/50/70；状态使用最短周期。", cci: "典型价偏离程度，参考线−100/0/100。", wr: "1—4个周期的威廉值，范围−100—0，参考−80/−50/−20；状态使用最短周期。", obv: "按相邻收盘涨跌累计成交量，附可编辑SMA均线，单位为股。",
    atr: "真实波幅的Wilder平滑值，曲线单位为元；游标另列ATR/收盘百分比。", bias: "收盘价相对各组MA的偏离百分比，并显示各周期方向是否一致。",
    rangeReturn: "当日涨跌按当前收盘与昨收比较，柱线统一红色；分钟图截至当前K线，周月线取期末交易日。同柱叠加四组区间涨幅，依次使用白、黄、紫、绿，宽度相同，短周期覆盖长周期。上涨空心、下跌实心，平盘为横线。Top按当前窗口及已显示时段，各区间与当日涨跌分别独立选取涨跌前X%，数量向上取整，边界并列全部保留；游标保留原始值。单位为%，缺少昨收或历史不足时留空。参考虚横线为±10%、±20%、±30%、±40%、±50%，保留零轴；纵轴至少覆盖−50%～50%，超出时随数据扩展，可通过“参考线”开关显示或隐藏。",
    dmi: "+DI、−DI、ADX与ADXR；Wilder平滑，ADXR按所设间隔比较。", roc: "收盘相对所设周期前的变动百分比及MA信号线。", mtm: "收盘减去所设周期前收盘价及MA信号线，单位为元。",
    trix: "三重EMA的单根变动百分比及EMA信号线。", mfi: "价格与成交量加权资金流，范围0—100。", cmf: "资金流量与成交量之比；零成交量窗口留空。", psy: "所设次数收盘变化中上涨的比例及MA信号线，范围0—100。" };
  Object.assign(subNames, { industryChange: "行业涨跌占比", industryAmplitude: "行业振幅占比", industryPriceChange: "行业涨跌幅统计" });
  Object.assign(subNames, { listBaseline: "列表基准涨跌数量", listMacd: "列表MACD多空数量" });
  Object.assign(subNames, { listChange: "列表涨跌幅统计", listAmplitude: "列表振幅统计", listThreshold: "列表阈值占比" });
  subDescriptions.listThreshold = "统计当前列表全部分页股票的涨跌幅或累计振幅严格大于／小于各自阈值的占比。涨跌幅带符号比较，两条件独立、允许重叠，相等不命中；有效股票均保留在分母。大于向上红柱、小于向下绿柱，读数均为非负占比。相对N交易日及固定基准沿用列表价格统计，缺行情、必要区间或因子时记为缺失。";
  subDescriptions.listChange = "统计当前列表全部分页股票的涨跌幅占比。相对日期按统一日历向前N个交易日收盘比较，不随K线周期换算。绝对涨跌幅达到阈值后区分涨跌，平盘单列；未达标股票仍留在有效分母。同窗口涨跌同色，上涨向上、下跌向下；固定基准回看包含未来基准。";
  subDescriptions.industryPriceChange = "统计当前股票所属标准行业全部成员，包含当前股票，历史使用当前成员。不受列表搜索、自选组和市场筛选影响。相对日期按统一日历向前N个交易日收盘比较，不随K线周期换算。绝对涨跌幅达到阈值后区分涨跌，平盘单列；未达标股票仍留在有效分母，缺行情、基准或因子时剔除。同窗口涨跌同色，上涨向上、下跌向下；固定基准回看包含未来基准。";
  subDescriptions.listAmplitude = "统计累计振幅达到阈值的股票占比：（区间最高−最低）÷基准收盘。排除较早比较时点的K线，包含较晚时点；相对日期分钟统计截至当前K线。固定基准回看包含未来基准／区间。行情、因子或统一日历历史不完整时留空。";
  subDescriptions.listBaseline = "统计当前列表全部分页的股票收盘价高于、低于或等于指定交易日日线收盘价的数量。包含基准日前后的整段已加载历史，属于固定日期回看统计；基准日无价格或因子时记为缺失，不使用邻近日期替代。";
  subDescriptions.listMacd = "统计当前列表全部分页股票的MACD多空数量：DIF高于DEA为多头，低于为空头，相等为中性。沿用当前周期参数与暖机规则，缺行情或因子时不沿用旧状态。";
  for (const kind of ["industryChange", "industryAmplitude"]) subDescriptions[kind] = "统计当前标准行业全部成员，包含当前股票，历史使用当前成员。跟随K线周期与涨跌幅副图的价格基准；缺行情、基准或因子时剔除。0、3、5、7、10%为严格累计阈值；五层柱从零点覆盖叠加，涨跌幅与振幅使用独立有效分母。";
  const colorNames = { previousClose: "全部与昨日收盘比较", previousLow: "全部与昨日最低价比较", previousHigh: "全部与昨日最高价比较", previousOpen: "全部与昨日开盘价比较", todayOpen: "全部与今日开盘价比较",
    openVsPreviousOpen: "今日开盘价比较昨日开盘价，全天统一配色",
    openVsPreviousClose: "今日开盘价比较昨日收盘价，全天统一配色",
    firstHigh: "首根比昨收，其余比首根最高价", firstLow: "首根比昨收，其余比首根最低价" };
  const candleStyleNames = { solid: "实心", upHollow: "阳空阴实", hollow: "全空心" };
  const gapLimits = [5, 10, 20, 50, 0];
  const gapContextColors = { before: "#548de0", up: "#f16b73", down: "#45c791", inactive: "#91a1b8" };
  function normalizeGapColorSpan(value = 10) {
    if (!Number.isInteger(value) || value < 1 || value > 2400) throw new Error("缺口配色范围须为1—2400的整数，单位为当前周期K线数。");
    return value;
  }
  const candleStyleDescriptions = { solid: "全部实体实心；平盘显示横线。", upHollow: "本根收盘高于开盘时空心，低于开盘时实心；平盘显示横线。",
    hollow: "阳线、阴线均为空心；平盘显示横线。" };
  const openingTrendNames = { highUp: "高开高走", lowDown: "低开低走", highDown: "高开低走", lowUp: "低开高走", neutral: "平开／持平" };
  const openingTrendModes = { highOpenUp: "highUp", lowOpenDown: "lowDown", highOpenDown: "highDown", lowOpenUp: "lowUp" };
  const openingTrendOrder = Object.values(openingTrendModes);
  const stageColorModes = {
    stageLowBull: { label: "阶段新低阳线", type: "low", bullish: true },
    stageHighBull: { label: "阶段新高阳线", type: "high", bullish: true },
    stageHighBear: { label: "阶段新高阴线", type: "high", bullish: false },
    stageLowBear: { label: "阶段新低阴线", type: "low", bullish: false }
  };
  for (const [mode, { label, type, bullish }] of Object.entries(stageColorModes)) colorNames[mode] =
    "仅突出" + label + "（" + (bullish ? "红" : "绿") + "色），其余灰色。按本根" + (type === "high" ? "最高" : "最低")
    + "价严格比较此前连续有效K线，不含当前根，相等不算突破；开收相等不命中。范围沿用新高／新低设置，背景开关不影响配色；色深按本根开收涨跌幅。";
  colorNames.aboveMa = "仅突出收盘价严格高于普通均线的K线：阳线红色、阴线绿色，其余灰色。均线使用当前周期收盘价，包含本根；周期可配置，默认20根，不随周期换算。相等、平盘、历史不足或无效数据为灰色；色深按本根开收涨跌幅，背景及主图均线开关不影响配色。";
  const regressionColorBasisNames = { price: "收盘价与回归线比较", open: "开盘价与回归线比较", high: "最高价与回归线比较", low: "最低价与回归线比较", slope: "回归线方向" };
  colorNames.regression = "回归线配色可选择收盘价、开盘价、最高价或最低价与回归线比较，高于为红、低于为绿；也可按回归线方向，上升为红、下降为绿。相等、历史不足或必要价格无效时灰色。回归线使用当前周期最近N根收盘价，包含本根，默认20根，不随周期换算；与主图回归线参数独立。实体、影线与量额柱统一配色，缩放、时段显隐和背景开关不改变计算。";
  function normalizeColorRegressionPeriod(value = 20) {
    if (!Number.isInteger(value) || value < 2 || value > 12000) throw new Error("配色回归周期须为2—12000的整数，单位为当前周期K线数。");
    return value;
  }
  function normalizeColorRegressionBasis(value = "price") {
    if (typeof value !== "string" || !Object.hasOwn(regressionColorBasisNames, value)) throw new Error("回归线配色规则须选择收盘价、开盘价、最高价、最低价与回归线比较或回归线方向。");
    return value;
  }
  const colorMaPeriodMax = 12000;
  function normalizeColorMaPeriod(value = 20) {
    if (!Number.isInteger(value) || value < 1 || value > colorMaPeriodMax) throw new Error("配色均线周期须为1—" + colorMaPeriodMax + "的整数，单位为当前周期K线数。");
    return value;
  }
  colorNames.openingTrend = "可多选开盘走势：高开高走红、低开低走绿、高开低走橙、低开高走蓝；未选中、平开、持平或缺数据为灰色。今日开盘与昨日收盘比较高低开，当前收盘与今日开盘比较走高走低；分钟图截至当前K线，色深按走高走低幅度。";
  colorNames.gapContext = "突出当前窗口缺口列表中每个缺口前后各N根K线：缺口前蓝色，向上缺口后红色，向下缺口后绿色，其余灰色；固定颜色，不随幅度加深。形成缺口的本根为后第1根，紧邻前根为前第1根，隐藏时段仍计数；包含已回补缺口，范围不因回补结束。重叠取最近缺口，同距优先缺口后。缺口色块及背景开关不影响配色。缺口前为历史对照，不生成交易信号。";
  const extremaColorModes = {
    stageHighNewLow: { label: "最高价创新低", type: "low", field: "h", crossField: "l", color: "#45c791" },
    stageLowNewHigh: { label: "最低价创新高", type: "high", field: "l", crossField: "h", color: "#f16b73" },
    priceVolumeLow: { label: "地价地量", type: "low", field: "l", volumeType: "volumeLow", color: "#45c791" },
    priceVolumeHigh: { label: "天价天量", type: "high", field: "h", volumeType: "volumeHigh", color: "#f16b73" }
  };
  for (const [mode, value] of Object.entries(extremaColorModes)) colorNames[mode] = value.label
    + (value.volumeType ? "：同根价格与成交量分别达到新高／新低及天量／地量范围下限；价格可选最高／最低价或收盘价。量能范围单位为当前周期K线数，使用单根量，日量能背景仍按交易日。"
      : "：同类价格比较当前与此前同类价格，整根突破比较当前最高与此前最低、或当前最低与此前最高。范围沿用新低／新高。")
    + "严格比较此前连续有效行情，不含当前根，相等不命中；包含窗口外及隐藏时段，不使用未来数据。历史不足、价格或量无效、缺时段及缺数据涨跌段中断历史。命中固定"
    + (value.type === "low" ? "绿色#45c791" : "红色#f16b73") + "，不分阳阴平盘，不随幅度加深；未命中灰色，背景与缺口开关独立。";
  colorNames.bodyChangeVsChange = "实体涨跌幅：同周期、同N区间、同复权，比较带符号的未舍入原值。实体涨跌幅＝（末根收盘价÷首根开盘价−1）×100%。实体上涨时，大于参考涨跌幅用红色、小于用橙色；实体下跌时，跌得更多用绿色、跌得更少用蓝色，例如实体−5%、参考−2%为绿色，实体−2%、参考−5%为蓝色。两者相等、实体平盘或任一比较值缺失为灰色；色深按实体涨跌幅的绝对值，20%及以上最深。参考涨跌幅以首根前收为基准，日线用昨收，分钟线用同日前一根收盘、每日首时段用昨收，周／月／涨跌段用上一周期收盘。配色N默认1，可设1—12000，各周期独立保存，与副图N独立；隐藏时段、价格来源及副图过滤不影响计算。实体、影线及量额柱同步配色，空心／实心仍由本根开收关系决定。";
  colorNames.amplitudeVsChange = "振幅大于涨幅：实际条件为振幅 > 绝对涨跌幅，比较未舍入原值并沿用浮点容差。最近N根当前周期K线含本根，以首根前收为基准；N默认1，各周期独立保存，与副图N独立。位置使用独立的最近L根真实高低价，包含本根；低位固定红色#f16b73，高位固定绿色#45c791。中间位置、未命中、未勾选、历史不足、基准缺失、行情中断或不完整涨跌段均灰色。实体、影线及量额柱同步，不随幅度加深；不要求放量或缩量，不使用未来行情。";
  const amplitudeChangeDefaults = () => ({ selected: ["low", "high"], periods: {}, positionPeriod: 60, lowThreshold: 20, highThreshold: 80 });
  function normalizeAmplitudeChangeColor(value = {}) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("振幅大于涨幅配色参数无效。");
    const result = { ...amplitudeChangeDefaults(), ...value };
    if (!Array.isArray(result.selected) || result.selected.some(key => !["low", "high"].includes(key))) throw new Error("振幅大于涨幅须选择低位或高位。");
    result.selected = ["low", "high"].filter(key => result.selected.includes(key));
    try { result.periods = normalizeChangeAmplitudePeriods(result.periods); }
    catch { throw new Error("振幅大于涨幅配色N须为1—12000的整数，且仅支持现有K线周期。"); }
    if (!Number.isInteger(result.positionPeriod) || result.positionPeriod < 2 || result.positionPeriod > 12000) throw new Error("振幅大于涨幅位置周期L须为2—12000的整数。");
    if (![result.lowThreshold, result.highThreshold].every(Number.isFinite)) throw new Error("振幅大于涨幅位置阈值须为有限数值。");
    if (!(0 <= result.lowThreshold && result.lowThreshold < result.highThreshold && result.highThreshold <= 100)) throw new Error("振幅大于涨幅位置阈值须满足0≤低位<高位≤100%。");
    return { selected: result.selected, periods: result.periods, positionPeriod: result.positionPeriod, lowThreshold: result.lowThreshold, highThreshold: result.highThreshold };
  }
  const amplitudeChangePeriod = (settings, period) => settings.amplitudeChangeColor?.periods?.[period] ?? 1;
  const volumePatterns = {
    lowVolumeUp: { label: "低位放量上涨", position: "low", volume: "expanded", shape: "up", color: "#f16b73", priority: 1 },
    lowVolumeDown: { label: "低位放量下跌", position: "low", volume: "expanded", shape: "down", color: "#45c791", priority: 1 },
    lowVolumeLowerShadow: { label: "低位放量长下影线", position: "low", volume: "expanded", shape: "lower", color: "#548de0", priority: 3 },
    lowVolumeUpperShadow: { label: "低位放量长上影线", position: "low", volume: "expanded", shape: "upper", color: "#efad46", priority: 3 },
    lowContractedDown: { label: "低位缩量下跌", position: "low", volume: "contracted", shape: "down", color: "#45c791", priority: 1 },
    lowVolumeStall: { label: "低位放量滞跌", position: "low", volume: "expanded", shape: "stallDown", color: "#b28ae6", priority: 2 },
    highVolumeUp: { label: "高位放量上涨", position: "high", volume: "expanded", shape: "up", color: "#f16b73", priority: 1 },
    highVolumeDown: { label: "高位放量下跌", position: "high", volume: "expanded", shape: "down", color: "#45c791", priority: 1 },
    highVolumeLowerShadow: { label: "高位放量长下影线", position: "high", volume: "expanded", shape: "lower", color: "#548de0", priority: 3 },
    highVolumeUpperShadow: { label: "高位放量长上影线", position: "high", volume: "expanded", shape: "upper", color: "#efad46", priority: 3 },
    highContractedUp: { label: "高位缩量上涨", position: "high", volume: "contracted", shape: "up", color: "#f16b73", priority: 1 },
    highVolumeStall: { label: "高位放量滞涨", position: "high", volume: "expanded", shape: "stallUp", color: "#ffd000", priority: 2 }
  };
  const volumePatternDefaults = () => ({ selected: ["lowVolumeUp", "lowVolumeDown", "highVolumeUp", "highVolumeDown"],
    positionPeriod: 60, volumePeriod: 20, lowThreshold: 20, highThreshold: 80, expansionRatio: 2, contractionRatio: .5,
    shadowBodyRatio: 2, shadowRangePct: 50, stallDownPct: 1, stallUpPct: 1 });
  function normalizeVolumePatternColor(value = {}) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("量价形态设置无效。");
    const result = { ...volumePatternDefaults(), ...value };
    if (!Array.isArray(result.selected) || result.selected.some(key => !Object.hasOwn(volumePatterns, key))) throw new Error("量价形态选择无效。");
    result.selected = Object.keys(volumePatterns).filter(key => result.selected.includes(key));
    for (const [key, minimum, name] of [["positionPeriod", 2, "位置周期"], ["volumePeriod", 1, "均量周期"]]) {
      if (!Number.isInteger(result[key]) || result[key] < minimum || result[key] > 12000) throw new Error("量价形态" + name + "须为" + minimum + "—12000的整数。");
    }
    const numericKeys = Object.keys(volumePatternDefaults()).filter(key => key !== "selected");
    if (numericKeys.some(key => !Number.isFinite(result[key]))) throw new Error("量价形态参数须为有限数值。");
    if (!(0 <= result.lowThreshold && result.lowThreshold < result.highThreshold && result.highThreshold <= 100)) throw new Error("量价形态位置阈值须满足0≤低位<高位≤100%。");
    if (!(result.expansionRatio > 1 && result.contractionRatio > 0 && result.contractionRatio < 1)) throw new Error("量价形态放量倍数须大于1，缩量倍数须在0与1之间。");
    if (!(result.shadowBodyRatio > 0 && result.shadowRangePct > 0 && result.shadowRangePct <= 100)) throw new Error("量价形态影线实体倍数须大于0，影线占比须大于0且不超过100%。");
    if ([result.stallDownPct, result.stallUpPct].some(n => n < 0 || n > 100)) throw new Error("量价形态滞跌／滞涨幅度须为0—100%。");
    return Object.fromEntries(Object.keys(volumePatternDefaults()).map(key => [key, result[key]]));
  }
  colorNames.volumePattern = "量价形态可多选：低／高位放量上涨、下跌、长下影线、长上影线，低位缩量下跌／放量滞跌，高位缩量上涨／放量滞涨。上涨红、下跌绿、下影蓝、上影橙、滞跌紫、滞涨黄；长影线优先于滞涨滞跌，再优先于上涨下跌。位置含本根，均量不含本根；使用当前周期同复权真实行情，历史不足或数据无效灰显。";
  const priceLevelColorModes = {
    supportBreakdown: { label: "跌破支撑位", level: "support", direction: "down", color: "#45c791" },
    bottomBreakdown: { label: "跌破抄底位", level: "bottom", direction: "down", color: "#45c791" },
    resistanceBreakout: { label: "突破阻力位", level: "resistance", direction: "up", color: "#f16b73" },
    topBreakout: { label: "突破逃顶位", level: "top", direction: "up", color: "#f16b73" }
  };
  for (const [mode, spec] of Object.entries(priceLevelColorModes)) colorNames[mode] = spec.label + "：本根收盘价严格"
    + (spec.direction === "down" ? "低于" : "高于") + "上一根结束时的" + spec.label.slice(2) + "，命中固定"
    + (spec.direction === "down" ? "绿色" : "红色") + "，不分阳阴平盘，不随幅度加深；相等、未命中或缺数据灰色。"
    + "共用图表页价位线的回看／确认参数，默认回看120根、左右各3根；参考区间不含本根，波段点须在上一根结束时已完成右侧确认。"
    + "历史不足、无对应波段点、无效行情、缺失交易日／时段或不完整涨跌段灰显。价位线显隐、背景和缺口开关不影响配色，当前价位线可能与上一根参考价不同。";
  const colorModes = Object.keys(colorNames);
  function normalizeOpeningTrends(value = []) {
    if (!Array.isArray(value) || value.some(trend => !openingTrendOrder.includes(trend))) throw new Error("开盘走势选择无效；须选择高开高走、低开低走、高开低走或低开高走。");
    return openingTrendOrder.filter(trend => value.includes(trend));
  }
  Object.assign(colorNames, Object.fromEntries(Object.entries(openingTrendModes).map(([mode, trend]) => [mode,
    "仅突出" + openingTrendNames[trend] + "（" + ({ highUp: "红", lowDown: "绿", highDown: "橙", lowUp: "蓝" })[trend]
      + "色），其他情况为灰色。今日开盘与昨日收盘比较高低开，当前收盘与今日开盘比较走高走低；分钟图截至当前K线，色深按走高走低幅度。平开、持平或缺基准为灰色。"])));
  function classifyOpeningTrend(opening, previousClose, close) {
    if (![opening, previousClose, close].every(value => Number.isFinite(value) && value > 0)) return null;
    if (opening === previousClose || close === opening) return "neutral";
    return opening > previousClose ? close > opening ? "highUp" : "highDown" : close < opening ? "lowDown" : "lowUp";
  }
  const recordTypes = { high: { label: "新高", color: "#f16c89" }, low: { label: "新低", color: "#42c7ad" },
    volumeLow: { label: "地量", color: "#8d92ef" }, volumeHigh: { label: "天量", color: "#efad46" } };
  const recordOpacities = { 3: .02, 5: .04, 10: .07, 20: .10, 30: .14, 60: .18, 120: .24, 240: .30 };
  const dayTimes = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"];
  const colors = ["#f5f5f5", "#ffd000", "#da48d6", "#23dc87", "#ff4d4f", "#2997ff", "#ff9f43", "#80dfdd"];
  const commonReferenceIndices = [
    { label: "上证指数", ids: ["sh:000001"], mark: "上" },
    { label: "深证成指", ids: ["sz:399001"], mark: "深" },
    { label: "创业板", ids: ["sz:399006"], mark: "创" },
    { label: "科创板", ids: ["sh:000680", "sh:000688"], mark: "科" },
    { label: "北交所", ids: ["bj:899050"], mark: "北" }
  ];
  const commonIndexMarker = boardId => commonReferenceIndices.find(index => index.ids.includes(boardId)) || null;
  function referenceIndexMarker(boardId, name) {
    if (!/^(sh|sz|bj):\d{6}$/.test(boardId)) return null;
    const index = commonIndexMarker(boardId);
    const [exchange, code] = boardId.split(":");
    const market = { sh: "沪", sz: "深", bj: "北" }[exchange];
    const label = name || index?.label || ({ sh: "沪市", sz: "深市", bj: "北交所" })[exchange] + "指数 " + code;
    const letters = Array.from(label);
    return { label, mark: index?.mark || (name ? letters.slice(0, 6).join("") + (letters.length > 6 ? "…" : "") : market + code) };
  }
  const priceRangeDefaults = () => ({ high: { min: 3, max: 480 }, low: { min: 3, max: 480 } });
  const priceLevelTypes = { support: { label: "支撑位", color: "#45c791" }, resistance: { label: "阻力位", color: "#f16b73" },
    bottom: { label: "抄底位", color: "#548de0" }, top: { label: "逃顶位", color: "#ffd000" } };
  const priceLevelDefaults = () => ({ enabled: true, visible: Object.fromEntries(Object.keys(priceLevelTypes).map(key => [key, true])), lookback: 120, confirmation: 3 });
  function normalizePriceLevels(value = priceLevelDefaults()) {
    const defaults = priceLevelDefaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("价位线设置无效。");
    const enabled = value.enabled === undefined ? defaults.enabled : value.enabled;
    const visible = value.visible === undefined ? defaults.visible : value.visible;
    if (typeof enabled !== "boolean" || !visible || typeof visible !== "object" || Array.isArray(visible)
      || Object.values(visible).some(flag => typeof flag !== "boolean")
      || Object.keys(visible).some(key => !Object.hasOwn(priceLevelTypes, key))) throw new Error("价位线显隐设置须为开启或关闭。");
    const lookback = value.lookback === undefined ? defaults.lookback : value.lookback;
    const confirmation = value.confirmation === undefined ? defaults.confirmation : value.confirmation;
    if (!Number.isInteger(lookback) || lookback < 7 || lookback > 12000) throw new Error("价位线回看根数须为7—12000的整数。");
    if (!Number.isInteger(confirmation) || confirmation < 1 || confirmation > 50) throw new Error("价位线确认根数须为1—50的整数。");
    if (lookback < confirmation * 2 + 1) throw new Error("价位线回看根数至少为确认根数的两倍加一。");
    return { enabled, visible: { ...defaults.visible, ...visible }, lookback, confirmation };
  }
  // Each loaded, immutable series owns its caches. Display filters never enter the calculation.
  function createPriceLevelCalculator(bars, { times = ["15:00"], period = "day", calendar = [] } = {}) {
    const invalid = [0], breaks = [0], lows = [], highs = [], ranges = new Map(), swings = new Map();
    const days = new Map(calendar.map((date, i) => [date, i]));
    bars.forEach((bar, i) => {
      const previous = bars[i - 1];
      const valid = bar && [bar.o, bar.h, bar.l, bar.c].every(value => Number.isFinite(value) && value > 0)
        && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c) && !(bar.cycle?.missingCount > 0);
      let adjacent = !previous || bar?.adjacent !== false;
      if (previous && bar && bar.adjacent === undefined && bar.date && previous.date) {
        adjacent = period === "cycle" ? previous.date + previous.time < bar.date + bar.time
          : times.length === 1 ? previous.date < bar.date
            : previous.date === bar.date ? times.indexOf(previous.time) >= 0 && times.indexOf(bar.time) === times.indexOf(previous.time) + 1
              : previous.date < bar.date && previous.time === times.at(-1) && bar.time === times[0];
        if (!["week", "month", "cycle"].includes(period) && previous.date !== bar.date
          && days.has(previous.date) && days.has(bar.date)) adjacent &&= days.get(bar.date) === days.get(previous.date) + 1;
      }
      invalid.push(invalid[i] + (valid ? 0 : 1));
      breaks.push(breaks[i] + (adjacent ? 0 : 1));
      lows.push(valid ? bar.l : null); highs.push(valid ? bar.h : null);
    });
    const remember = (cache, key, value) => {
      if (cache.size >= 4) cache.delete(cache.keys().next().value);
      cache.set(key, value); return value;
    };
    const upperBound = (points, index) => {
      let lo = 0, hi = points.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (points[mid] <= index) lo = mid + 1; else hi = mid; }
      return lo;
    };
    return (index, rawSettings = priceLevelDefaults()) => {
      const { lookback, confirmation } = normalizePriceLevels(rawSettings);
      const result = { index, start: Math.max(0, index - lookback + 1), count: Math.max(0, Math.min(index + 1, lookback)), reason: null,
        values: { support: null, resistance: null, bottom: null, top: null } };
      if (!Number.isInteger(index) || index < 0 || index >= bars.length) return { ...result, reason: "无可见K线" };
      if (index + 1 < lookback) return { ...result, reason: `历史不足${lookback}根（当前仅${index + 1}根）` };
      const start = result.start;
      if (invalid[index + 1] !== invalid[start] || breaks[index + 1] !== breaks[start + 1]) return { ...result, reason: "回看区间存在无效行情或缺失时段" };
      let range = ranges.get(lookback);
      if (!range) range = remember(ranges, lookback, { low: rollingExtreme(lows, lookback, false), high: rollingExtreme(highs, lookback, true) });
      let points = swings.get(confirmation);
      if (!points) {
        points = { low: [], high: [] };
        const trailingLow = rollingExtreme(lows, confirmation, false), trailingHigh = rollingExtreme(highs, confirmation, true);
        for (let i = confirmation; i + confirmation < bars.length; i++) {
          if (invalid[i + confirmation + 1] !== invalid[i - confirmation]
            || breaks[i + confirmation + 1] !== breaks[i - confirmation + 1]) continue;
          if (lows[i] < trailingLow[i - 1] && lows[i] < trailingLow[i + confirmation]) points.low.push(i);
          if (highs[i] > trailingHigh[i - 1] && highs[i] > trailingHigh[i + confirmation]) points.high.push(i);
        }
        remember(swings, confirmation, points);
      }
      const values = result.values, close = bars[index].c;
      values.bottom = range.low[index]; values.top = range.high[index];
      // Both neighbours must be inside this trailing window; right confirmation cannot exceed index.
      for (const [type, key, prices] of [["low", "support", lows], ["high", "resistance", highs]]) {
        const candidates = points[type];
        for (let j = upperBound(candidates, index - confirmation) - 1; j >= 0 && candidates[j] >= start + confirmation; j--) {
          const price = prices[candidates[j]];
          if (key === "support" ? price <= close && (values[key] === null || price > values[key])
            : price >= close && (values[key] === null || price < values[key])) values[key] = price;
        }
      }
      return result;
    };
  }
  const recordRangeMax = 2400;
  const volumeRangeDefaults = (min = 3, max = 480) => ({ volumeHigh: { min, max }, volumeLow: { min, max } });
  const recordDefaults = () => ({ enabled: true, periods: [5, 20, 60], types: Object.keys(recordTypes), priceRanges: priceRangeDefaults(), volumeRanges: volumeRangeDefaults() });
  const chipLines = { cost5: "5%成本", cost50: "50%成本", cost95: "95%成本", average: "平均成本" };
  const subUnits = { volume: "股", amount: "元", macd: "元", kdj: "", rsi: "", cci: "", wr: "", obv: "股", atr: "元", bias: "%", dmi: "%", roc: "%", mtm: "元", trix: "%", mfi: "", cmf: "", psy: "%", rangeReturn: "%", changeAmplitude: "%" };
  Object.assign(subUnits, { industryChange: "%", industryAmplitude: "%", industryPriceChange: "%", bodyChange: "%" });
  Object.assign(subUnits, { listChange: "%", listAmplitude: "%", listThreshold: "%" });
  const eventTypes = { high: "新高", low: "新低", volumeHigh: "天量", volumeLow: "地量", golden: "金叉", dead: "死叉", overbought: "超买", oversold: "超卖" };
  const eventDefaults = () => ({ enabled: false, metric: "record:20", lookbacks: [5, 20, 60], types: Object.keys(eventTypes) });
  const markerKinds = { index: "参考指数", industry: "行业", indicator: "指标事件", signal: "回测收盘信号", trade: "成交买卖点",
    statisticsRecords: "统计新高新低", statisticsBreadth: "统计多头空头", statisticsChange: "统计涨跌幅", statisticsAmplitude: "统计振幅", stockEvent: "个股事件" };
  const markerStyleNames = { triangle: "三角", line: "竖线", circle: "圆点", diamond: "菱形", square: "方块", arrow: "箭头", bar: "短柱" };
  const markerStyleOptions = (mixed = false) => (mixed ? '<option value="mixed" disabled>按分类设置</option>' : "")
    + Object.entries(markerStyleNames).map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  function markerStyleFor(settings, kind) {
    if (kind === "statistics") {
      const records = markerStyleFor(settings, "statisticsRecords"), breadth = markerStyleFor(settings, "statisticsBreadth");
      return records === breadth ? records : "mixed";
    }
    if (kind === "stockEvent") return settings.markerStyles?.stockEvent ?? "arrow";
    if (["statisticsChange", "statisticsAmplitude"].includes(kind)) return settings.markerStyles?.[kind] ?? "line";
    return settings.markerStyles?.[kind] ?? (kind === "statisticsRecords" || kind === "statisticsBreadth"
      ? settings.markerStyles?.statistics ?? "line" : settings.markerStyle ?? "line");
  }
  function sharedMarkerStyle(settings) {
    const styles = Object.keys(markerKinds).map(kind => markerStyleFor(settings, kind));
    return styles.every(style => style === styles[0]) ? styles[0] : "mixed";
  }
  function eventShape(style, { x, y, top, bottom, size = 5, up = true, color, hollow = false, dash = false, slotWidth, value }) {
    if (typeof style !== "string" || !Object.hasOwn(markerStyleNames, style)) throw new Error("事件标记样式无效。");
    if (style === "line") return { tag: "line", attrs: { x1: x, x2: x, y1: top, y2: bottom, stroke: color, "stroke-width": hollow ? 1 : 1.5, "stroke-dasharray": dash || hollow ? "6,4" : "none" } };
    if (Number.isFinite(slotWidth)) size = Math.min(size, Math.max(0, slotWidth) * .4);
    if (Number.isFinite(top) && Number.isFinite(bottom)) {
      size = Math.min(size, Math.max(0, bottom - top) / 2);
      y = Math.max(top + size, Math.min(bottom - size, y ?? top + size));
    }
    const attrs = { fill: hollow ? "none" : color, stroke: color, "stroke-width": hollow ? 1.5 : 1 };
    if (Number.isFinite(slotWidth)) attrs["stroke-width"] = Math.min(attrs["stroke-width"], size * .5);
    if (style === "bar") {
      const span = value === undefined ? { top: y - size, bottom: y + size } : signedMarkerSpan(value, { top, bottom });
      if (!span) return null;
      const width = Math.min(4, size, Number.isFinite(slotWidth) ? Math.max(0, slotWidth) * .35 : 4);
      return { tag: "rect", attrs: { x: x - width / 2, y: span.top, width, height: span.bottom - span.top,
        ...attrs, "stroke-width": Math.min(hollow ? 1.5 : 1, width * .25), "vector-effect": "non-scaling-stroke" } };
    }
    if (style === "circle") return { tag: "circle", attrs: { cx: x, cy: y, r: size, ...attrs } };
    if (style === "square") return { tag: "rect", attrs: { x: x - size, y: y - size, width: size * 2, height: size * 2, ...attrs } };
    let d;
    if (style === "diamond") d = `M${x},${y - size}L${x + size},${y}L${x},${y + size}L${x - size},${y}Z`;
    else if (style === "arrow") {
      const direction = up ? -1 : 1, shaft = size * .35;
      d = `M${x},${y + direction * size}L${x - size},${y}L${x - shaft},${y}L${x - shaft},${y - direction * size}L${x + shaft},${y - direction * size}L${x + shaft},${y}L${x + size},${y}Z`;
    } else d = up ? `M${x},${y - size}L${x - size},${y + size}L${x + size},${y + size}Z`
      : `M${x},${y + size}L${x - size},${y - size}L${x + size},${y - size}Z`;
    return { tag: "path", attrs: { d, ...attrs } };
  }
  const subPaneOrder = ["amount", "changeAmplitude", "rangeReturn", "volume", "macd", "kdj", "rsi", "cci", "obv"];
  const listPriceStatsDefaults = () => ({ comparisonMode: "relative", windows: [1, 3, 6, 10, 20], changeThreshold: 0, amplitudeThreshold: 0 });
  function normalizeListPriceStats(value = listPriceStatsDefaults()) {
    if (!value || Array.isArray(value) || !["relative", "fixed"].includes(value.comparisonMode)
      || !Array.isArray(value.windows) || value.windows.length < 1 || value.windows.length > 8
      || new Set(value.windows).size !== value.windows.length || value.windows.some(n => !Number.isInteger(n) || n < 1 || n > 3840)
      || [value.changeThreshold, value.amplitudeThreshold].some(n => !Number.isFinite(n) || n < 0)) throw new Error("列表统计须选择1—8个不同的1—3840交易日窗口，阈值须为非负有限数。");
    return { comparisonMode: value.comparisonMode, windows: [...value.windows].sort((a, b) => a - b), changeThreshold: value.changeThreshold, amplitudeThreshold: value.amplitudeThreshold };
  }
  const listThresholdStatsDefaults = () => ({ metric: "change", comparisonMode: "relative", windows: [1, 3, 6, 10, 20],
    change: { greater: 5, less: -5 }, amplitude: { greater: 7, less: 7 } });
  function normalizeListThresholdStats(value) {
    const defaults = listThresholdStatsDefaults();
    value = value === undefined ? defaults : value;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("列表阈值占比配置无效。");
    const config = { ...defaults, ...value, change: { ...defaults.change, ...value.change }, amplitude: { ...defaults.amplitude, ...value.amplitude } };
    if (!["change", "amplitude"].includes(config.metric)) throw new Error("列表阈值占比指标须为涨跌幅或振幅。");
    if (!["relative", "fixed"].includes(config.comparisonMode)) throw new Error("列表阈值占比比较模式无效。");
    if (!Array.isArray(config.windows) || config.windows.length < 1 || config.windows.length > 8
      || new Set(config.windows).size !== config.windows.length || config.windows.some(n => !Number.isInteger(n) || n < 1 || n > 3840)) throw new Error("列表阈值占比须选择1—8个不同的1—3840交易日窗口。");
    for (const metric of ["change", "amplitude"]) {
      if (value[metric] !== undefined && (!value[metric] || typeof value[metric] !== "object" || Array.isArray(value[metric]))
        || [config[metric].greater, config[metric].less].some(n => !Number.isFinite(n))) throw new Error("大于、小于阈值须为有限数，单位为%。");
      if (metric === "amplitude" && [config.amplitude.greater, config.amplitude.less].some(n => n < 0)) throw new Error("振幅的大于、小于阈值须为非负有限数，单位为%。");
    }
    return { metric: config.metric, comparisonMode: config.comparisonMode, windows: [...config.windows].sort((a, b) => a - b),
      change: { greater: config.change.greater, less: config.change.less }, amplitude: { greater: config.amplitude.greater, less: config.amplitude.less } };
  }
  function normalizeChangeAmplitudePeriods(value = {}) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.entries(value).some(([period, n]) => !Object.hasOwn(parameters.periodNames, period)
        || !Number.isInteger(n) || n < 1 || n > 12000)) throw new Error("涨跌幅及振幅计算周期数N须为1—12000的整数，且仅支持现有K线周期。");
    return { ...value };
  }
  function normalizeBodyChangePeriods(value = {}) {
    try { return normalizeChangeAmplitudePeriods(value); }
    catch { throw new Error("实体涨幅计算周期数N须为1—12000的整数，且仅支持现有K线周期。"); }
  }
  const bodyChangePeriod = (settings, period) => settings.bodyChangePeriods?.[period] ?? 1;
  function normalizeColorBodyChangePeriods(value = {}) {
    try { return normalizeChangeAmplitudePeriods(value); }
    catch { throw new Error("实体涨跌幅与涨跌幅配色N须为1—12000的整数，且仅支持现有K线周期。"); }
  }
  const colorBodyChangePeriod = (settings, period) => settings.colorBodyChangePeriods?.[period] ?? 1;
  const changeAmplitudePeriod = (settings, period) => settings.changeAmplitudePeriods?.[period] ?? 1;
  function normalizeChangeAmplitudeCompare(value = { change: "ge", amplitude: "ge" }) {
    if (!value || ["change", "amplitude"].some(key => !["gt", "ge", "lt", "le"].includes(value[key]))) throw new Error("绝对值比较须选择 >、≥、< 或 ≤。");
    return { change: value.change, amplitude: value.amplitude };
  }
  function normalizeChangeAmplitudeRanking(value = null) {
    if (value === null || value === undefined) return null;
    const valid = side => side && typeof side.enabled === "boolean" && Number.isFinite(side.percent) && side.percent > 0 && side.percent <= 100 && ["max", "min"].includes(side.rank);
    if (!valid(value.change) || !valid(value.amplitude) || !["separate", "combined"].includes(value.change.group)) throw new Error("两条序列的Top比例须大于0且不超过100，并选择有效排名方式。");
    return { change: { enabled: value.change.enabled, percent: value.change.percent, rank: value.change.rank, group: value.change.group },
      amplitude: { enabled: value.amplitude.enabled, percent: value.amplitude.percent, rank: value.amplitude.rank } };
  }
  function passesAbsolute(value, threshold, operation = "ge") {
    if (!Number.isFinite(value)) return false;
    const magnitude = Math.abs(value);
    return operation === "gt" ? magnitude > threshold : operation === "lt" ? magnitude < threshold : operation === "le" ? magnitude <= threshold : magnitude >= threshold;
  }
  const amplitudeAnomaly = (change, amplitude) => Number.isFinite(change) && Number.isFinite(amplitude)
    && amplitude < Math.abs(change) - 1e-10 * Math.max(1, Math.abs(change), Math.abs(amplitude));
  const periodUnit = period => ({ day: "日", week: "周", month: "月", cycle: "段" }[period] || "根");
  const defaultSubPanes = () => subPaneOrder.map((subIndicator, index) => ({ subIndicator, visible: index === 0,
    bodyChangePeriods: {},
    dailyParameters: parameters.defaults(), periodOverrides: {}, subDisplay: { references: true, states: true },
    changeAmplitudePeriods: {}, changeAmplitudeCompare: { change: "ge", amplitude: "ge" }, changeAmplitudeRanking: null, changeAmplitudeHighlight: true, changeAmplitudeFilter: { change: 0, amplitude: 0 }, changeAmplitudeTop: { mode: "off", percent: 10 }, rangeReturnTop: { mode: "off", percent: 10 }, listBaselineDate: null, listPriceStats: listPriceStatsDefaults(), listThresholdStats: listThresholdStatsDefaults() }));
  const defaults = () => ({ version: 4, amplitudeChangeColor: amplitudeChangeDefaults(), volumePatternColor: volumePatternDefaults(), colorBodyChangePeriods: {}, bodyChangePeriods: {}, cursorCloseLine: true, windowCloseLine: true, priceLevels: priceLevelDefaults(), priceSources: parameters.defaultPriceSources(), colorStyle: "segments", overlays: [], dailyParameters: parameters.defaults(), periodOverrides: {}, chipLines: Object.keys(chipLines), chipSource: "local", chipLookback: 120, subIndicator: "amount", subDisplay: { references: true, states: true }, changeAmplitudePeriods: {}, changeAmplitudeCompare: { change: "ge", amplitude: "ge" }, changeAmplitudeRanking: null, changeAmplitudeHighlight: true, changeAmplitudeFilter: { change: 0, amplitude: 0 }, changeAmplitudeTop: { mode: "off", percent: 10 }, rangeReturnTop: { mode: "off", percent: 10 }, listBaselineDate: null, listPriceStats: listPriceStatsDefaults(), listThresholdStats: listThresholdStatsDefaults(), subPanes: defaultSubPanes(), activeSubPane: 1, colorMode: "previousClose", extremaColorComparison: "sameField", priceVolumeColorPrice: "highLow", colorMaPeriod: 20, colorRegressionPeriod: 20, colorRegressionBasis: "price", gapColorSpan: 10, openingTrends: [], candleStyle: "solid", showBackgroundBlocks: true, showGaps: true, gapLimit: 20, records: recordDefaults(), markerStyle: "line", events: eventDefaults() });
  function normalizeSubPane(value) {
    if (!value || !Object.hasOwn(subNames, value.subIndicator) || typeof value.visible !== "boolean") throw new Error("副图指标或显隐设置无效。");
    const subDisplay = value.subDisplay ?? { references: true, states: true };
    if (typeof subDisplay.references !== "boolean" || typeof subDisplay.states !== "boolean") throw new Error("副图显示设置无效。");
    const filter = value.changeAmplitudeFilter ?? { change: 0, amplitude: 0 };
    const baselineDate = value.listBaselineDate ?? null;
    if (baselineDate !== null && (typeof baselineDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(baselineDate)
      || !Number.isFinite(Date.parse(baselineDate + "T00:00:00Z")) || new Date(baselineDate + "T00:00:00Z").toISOString().slice(0, 10) !== baselineDate)) throw new Error("列表基准日期须为有效日期（YYYY-MM-DD）。");
    if (!filter || Array.isArray(filter) || Object.keys(filter).some(key => !["change", "amplitude"].includes(key))
      || ["change", "amplitude"].some(key => !Number.isFinite(filter[key]) || filter[key] < 0)) throw new Error("涨跌幅及振幅阈值须为非负有限数，单位为%。");
    return { subIndicator: value.subIndicator, visible: value.visible, ...parameters.migrate({ ...value, version: value.version ?? 3 }),
      subDisplay: { ...subDisplay }, bodyChangePeriods: normalizeBodyChangePeriods(value.bodyChangePeriods), changeAmplitudePeriods: normalizeChangeAmplitudePeriods(value.changeAmplitudePeriods),
      changeAmplitudeFilter: { ...filter }, changeAmplitudeTop: normalizeTopFilter(value.changeAmplitudeTop),
      changeAmplitudeCompare: normalizeChangeAmplitudeCompare(value.changeAmplitudeCompare), changeAmplitudeRanking: normalizeChangeAmplitudeRanking(value.changeAmplitudeRanking),
      changeAmplitudeHighlight: value.changeAmplitudeHighlight !== false,
      rangeReturnTop: normalizeTopFilter(value.rangeReturnTop), listBaselineDate: baselineDate, listPriceStats: normalizeListPriceStats(value.listPriceStats), listThresholdStats: normalizeListThresholdStats(value.listThresholdStats) };
  }
  // Top-level fields remain available to single-pane callers and older research schemes.
  function activateSubPane(settings, number = settings.activeSubPane) {
    if (!Number.isInteger(number) || number < 1 || number > 9) throw new Error("副图编辑编号须为1—9。");
    const pane = settings.subPanes[number - 1];
    return { ...settings, activeSubPane: number, subIndicator: pane.subIndicator, subDisplay: pane.subDisplay,
      bodyChangePeriods: pane.bodyChangePeriods,
      changeAmplitudeCompare: pane.changeAmplitudeCompare, changeAmplitudeRanking: pane.changeAmplitudeRanking, changeAmplitudeHighlight: pane.changeAmplitudeHighlight,
      changeAmplitudePeriods: pane.changeAmplitudePeriods, changeAmplitudeFilter: pane.changeAmplitudeFilter, changeAmplitudeTop: pane.changeAmplitudeTop, rangeReturnTop: pane.rangeReturnTop, listBaselineDate: pane.listBaselineDate ?? null, listPriceStats: pane.listPriceStats, listThresholdStats: pane.listThresholdStats };
  }
  function updateSubPane(settings, number, patch) {
    if (!Number.isInteger(number) || number < 1 || number > 9) throw new Error("副图编号须为1—9。");
    const subPanes = settings.subPanes.map((pane, index) => index === number - 1 ? normalizeSubPane({ ...pane, ...patch }) : pane);
    return activateSubPane({ ...settings, subPanes });
  }
  function normalizeTopFilter(value = { mode: "off", percent: 10 }) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !["mode", "percent"].includes(key))
      || !["off", "up", "down", "both"].includes(value.mode)
      || !Number.isFinite(value.percent) || value.percent <= 0 || value.percent > 100) {
      throw new Error("Top筛选须选择有效方向，百分比须为大于0且不超过100的有限数。");
    }
    return { mode: value.mode, percent: value.percent };
  }
  const breadthThresholds = [0, 3, 5, 7, 10];
  function resolveIndustry(groups, key) {
    const priority = group => group.section === "行业" ? 0 : group.section === "细分行业" ? 1 : 2;
    return groups.filter(group => group.id !== "industry:unknown" && group.name !== "未分类"
      && (group.members?.has(key) || group.codes?.includes(key)))
      .sort((a, b) => priority(a) - priority(b) || b.id.length - a.id.length || a.id.localeCompare(b.id))[0] || null;
  }
  function rankReferenceMarkers(markers, percent) {
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) throw new Error("参考标记Top百分比须大于0且不超过100。");
    const samples = new Map(), retained = new Map();
    for (const marker of markers) for (const source of marker.sources) for (const reason of source.reasons) {
      const value = reason === "amplitude" ? source.amplitude : reason === "down" ? -source.change : source.change;
      if (!Number.isFinite(value) || value <= 0) continue;
      const key = source.boardId + ":" + reason;
      if (!samples.has(key)) samples.set(key, []);
      samples.get(key).push({ date: marker.date, value });
    }
    for (const [key, rows] of samples) {
      rows.sort((a, b) => b.value - a.value);
      const target = Math.ceil(rows.length * percent / 100), cutoff = rows[target - 1].value;
      const dates = new Set(rows.filter(row => row.value >= cutoff).map(row => row.date));
      retained.set(key, { dates, total: rows.length, retained: dates.size, cutoff });
    }
    return markers.map(marker => ({ ...marker, sources: marker.sources.flatMap(source => {
      const reasons = source.reasons.filter(reason => retained.get(source.boardId + ":" + reason)?.dates.has(marker.date));
      if (!reasons.length) return [];
      const rankings = Object.fromEntries(reasons.map(reason => {
        const { dates, ...stats } = retained.get(source.boardId + ":" + reason);
        return [reason, stats];
      }));
      return [{ ...source, reasons, top: { percent, rankings } }];
    }) })).filter(marker => marker.sources.length);
  }
  function summarizeSamples(samples, total) {
    samples.sort((a, b) => Math.abs(a) - Math.abs(b));
    const middle = Math.floor(samples.length / 2);
    return { count: samples.length, rate: total ? samples.length / total * 100 : null,
      minimum: samples[0] ?? null, maximum: samples.at(-1) ?? null,
      average: samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : null,
      median: samples.length ? samples.length % 2 ? samples[middle] : (samples[middle - 1] + samples[middle]) / 2 : null };
  }
  function summarizeChangeAmplitude(values, visibleIndices, includeSegments = false) {
    const indices = new Set(visibleIndices);
    const groups = { up: [], down: [], flat: [] };
    let count = 0;
    for (const index of indices) {
      const value = values[index];
      if (!Number.isFinite(value)) continue;
      const direction = value > 0 ? "up" : value < 0 ? "down" : "flat";
      groups[direction].push(value); count++;
    }
    return { total: indices.size, count, missing: indices.size - count,
      ...Object.fromEntries(Object.entries(groups).map(([direction, samples]) => [direction, summarizeSamples(samples, count)])),
      ...(includeSegments ? { segments: Object.fromEntries(["up", "down"].map(direction => [direction,
        breadthThresholds.map((lower, i) => {
          const upper = breadthThresholds[i + 1] ?? Infinity;
          return { lower, upper: Number.isFinite(upper) ? upper : null,
            label: i === 0 ? "(0,3)" : `[${lower},${Number.isFinite(upper) ? upper : "+∞"})`,
            ...summarizeSamples(groups[direction].filter(value => Math.abs(value) >= lower && Math.abs(value) < upper), count) };
        })
      ])) } : {}) };
  }
  // Rank raw returns before thresholds without changing cached values.
  function rankTopReturns(values, drawnValues, top, indices) {
    if (top.mode === "off") return { values: drawnValues, topSummary: null, topStatistics: null };
    const groups = Object.fromEntries(["up", "down"].map(direction => {
      const samples = [...indices].map(index => values[index]).filter(value => Number.isFinite(value)
        && (direction === "up" ? value > 0 : value < 0)).map(Math.abs).sort((a, b) => b - a);
      const count = samples.length ? Math.max(1, Math.ceil(samples.length * top.percent / 100)) : 0;
      return [direction, { total: samples.length, cutoff: count ? samples[count - 1] : null, displayed: 0 }];
    }));
    const histogram = drawnValues.map((value, index) => {
      const raw = values[index], direction = raw > 0 ? "up" : raw < 0 ? "down" : null;
      if (!indices.has(index) || !Number.isFinite(value) || !direction
        || top.mode !== "both" && top.mode !== direction || Math.abs(raw) < groups[direction].cutoff) return null;
      groups[direction].displayed++;
      return value;
    });
    return { values: histogram, topSummary: { ...top, ...groups }, topStatistics: summarizeChangeAmplitude(histogram, indices, true) };
  }
  function filterChangeAmplitudeTop(sub, rawTop, visibleIndices, rawRanking = null) {
    const top = normalizeTopFilter(rawTop), indices = new Set(visibleIndices);
    const ranking = normalizeChangeAmplitudeRanking(rawRanking);
    if (ranking) {
      function filter(raw, drawn, options, separate = false) {
        if (!options.enabled) return { values: drawn, groups: null };
        const groupKeys = separate ? ["up", "down"] : ["combined"];
        const groups = Object.fromEntries(groupKeys.map(key => {
          const samples = [...indices].map(i => raw[i]).filter(value => Number.isFinite(value) && (key === "combined" || (key === "up" ? value > 0 : value < 0)))
            .map(Math.abs).sort((a, b) => options.rank === "min" ? a - b : b - a);
          const count = Math.ceil(samples.length * options.percent / 100);
          return [key, { total: samples.length, cutoff: count ? samples[count - 1] : null, displayed: 0 }];
        }));
        const values = drawn.map((value, i) => {
          const rawValue = raw[i], key = separate ? rawValue > 0 ? "up" : rawValue < 0 ? "down" : null : "combined", stats = groups[key];
          if (!indices.has(i) || !Number.isFinite(value) || !stats || stats.cutoff === null || !passesAbsolute(rawValue, stats.cutoff, options.rank === "min" ? "le" : "ge")) return null;
          stats.displayed++; return value;
        });
        return { values, groups };
      }
      const change = filter(sub.rawValues.change, sub.histogram, ranking.change, ranking.change.group === "separate");
      if (ranking.change.enabled && ["up", "down"].includes(top.mode)) change.values = change.values.map(value => Number.isFinite(value) && (top.mode === "up" ? value > 0 : value < 0) ? value : null);
      const amplitude = filter(sub.rawValues.amplitude, sub.lines[0].values, ranking.amplitude);
      const empty = { total: 0, cutoff: null, displayed: 0 };
      return { ...sub, histogram: change.values, lines: [{ ...sub.lines[0], values: amplitude.values }], ranking,
        windowSummary: summarizeChangeAmplitude(sub.rawValues.change, indices),
        topSummary: ranking.change.enabled ? { mode: "both", percent: ranking.change.percent, rank: ranking.change.rank, group: ranking.change.group,
          up: change.groups.up || change.groups.combined || empty, down: change.groups.down || empty } : null,
        ...(ranking.change.enabled && change.groups.combined ? { combinedTop: change.groups.combined } : {}),
        amplitudeTopSummary: amplitude.groups, topStatistics: ranking.change.enabled ? summarizeChangeAmplitude(change.values, indices, true) : null };
    }
    const { values, ...summary } = rankTopReturns(sub.rawValues.change, sub.histogram, top, indices);
    return { ...sub, histogram: values, windowSummary: summarizeChangeAmplitude(sub.rawValues.change, indices), ...summary };
  }
  function filterRangeReturnTop(sub, rawTop, visibleIndices) {
    const top = normalizeTopFilter(rawTop), indices = new Set(visibleIndices);
    const filter = series => {
      const rawValues = series.rawValues || series.values;
      return { ...series, rawValues, ...rankTopReturns(rawValues, rawValues, top, indices) };
    };
    return { ...sub, dailyHistogram: sub.dailyHistogram ? filter(sub.dailyHistogram) : null, histograms: sub.histograms.map(filter) };
  }
  function annotateTopSignals(bars, rawSub, filteredSub, selectedTimes, context = {}) {
    const series = rawSub.id === "changeAmplitude" ? [{ raw: rawSub.rawValues.change, drawn: rawSub.histogram,
      visible: filteredSub.histogram, top: filteredSub.topSummary, combined: filteredSub.combinedTop }]
      : rawSub.id === "rangeReturn" ? [rawSub.dailyHistogram, ...rawSub.histograms].filter(Boolean).map((item, index) => {
        const filtered = [filteredSub.dailyHistogram, ...filteredSub.histograms].filter(Boolean)[index];
        return { raw: item.rawValues || item.values, drawn: item.values, visible: filtered.values, top: filtered.topSummary };
      }) : [];
    if (!series.some(item => item.top)) return { ...filteredSub, signalAnnotations: [] };
    const times = new Set(selectedTimes);
    const dates = [...new Set([...(context.dates || []), ...bars.map(bar => bar.date)])].sort();
    const positions = new Map(dates.map((date, i) => [date, i]));
    const signals = Array(bars.length).fill(null);
    let previousIndex = null;
    for (let index = 0; index < bars.length; index++) {
      const bar = bars[index];
      if (!times.has(bar.time)) continue;
      const matches = series.some(item => {
        const value = item.raw[index], direction = value > 0 ? "up" : value < 0 ? "down" : null;
        const cutoff = direction && (item.combined || item.top?.[direction])?.cutoff;
        return Number.isFinite(value) && Number.isFinite(item.drawn[index]) && direction && Number.isFinite(cutoff)
          && (item.top.mode === "both" || item.top.mode === direction) && (item.top.rank === "min" ? Math.abs(value) <= cutoff : Math.abs(value) >= cutoff);
      });
      if (!matches) continue;
      if (series.some(item => Number.isFinite(item.visible[index]) && item.visible[index] !== 0)) {
        const prior = context.priorFiveReturns?.[bar.date];
        signals[index] = { previousIndex,
          gapDays: previousIndex === null ? null : positions.get(bar.date) - positions.get(bars[previousIndex].date),
          gapReason: previousIndex === null ? "已加载历史中无此前信号" : null,
          priorFiveReturn: Number.isFinite(prior?.returnPct) ? prior.returnPct : null,
          priorFiveReason: Number.isFinite(prior?.returnPct) ? null : prior?.reason || "缺少前5日累计涨跌幅的日线辅助数据" };
      }
      previousIndex = index;
    }
    return { ...filteredSub, signalAnnotations: signals };
  }
  function signedMarkerSpan(value, { top, bottom, zeroHeight = 0 }) {
    if (!Number.isFinite(value) || value === 0 && zeroHeight === 0) return null;
    const paneHeight = Math.max(0, bottom - top);
    const heightRatio = .5 * Math.log1p(Math.min(Math.abs(value), 10)) / Math.log1p(10);
    const height = value === 0 ? Math.min(zeroHeight, paneHeight * .5)
      : paneHeight * heightRatio;
    return { top: value > 0 ? bottom - height : top, bottom: value > 0 ? bottom : top + height };
  }
  function shapeVerticalBounds(shape) {
    const attrs = shape?.attrs || {};
    if (shape?.tag === "line") return { top: Math.min(attrs.y1, attrs.y2), bottom: Math.max(attrs.y1, attrs.y2) };
    if (shape?.tag === "circle") return { top: attrs.cy - attrs.r, bottom: attrs.cy + attrs.r };
    if (shape?.tag === "rect") return { top: attrs.y, bottom: attrs.y + attrs.height };
    if (shape?.tag === "path") {
      const numbers = String(attrs.d || "").match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
      const ys = numbers.filter((_, index) => index % 2 === 1);
      if (ys.length) return { top: Math.min(...ys), bottom: Math.max(...ys) };
    }
    return null;
  }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
  function referenceLabelMark(index, shape, style, options, panelBottom, labelLeft, labelRight) {
    const bounds = shapeVerticalBounds(shape);
    if (!bounds) return null;
    const text = index.mark, width = Array.from(text).reduce((sum, letter) => sum + (letter.charCodeAt(0) < 128 ? 8 : 12), 0);
    const top = options.top, bottom = Number.isFinite(panelBottom) ? panelBottom : options.bottom;
    const fontSize = 12, gap = 4, lineHeight = 16;
    let x = options.x;
    if (Number.isFinite(labelLeft)) x = Math.max(labelLeft + width / 2, x);
    if (Number.isFinite(labelRight)) x = Math.min(labelRight - width / 2, x);
    // A through-line has no single near edge: its index abbreviation remains at the top by design.
    const side = style === "line" || (bounds.top + bounds.bottom) / 2 <= (top + bottom) / 2 ? "top" : "bottom";
    const minY = top + fontSize, maxY = Math.max(minY, bottom - 1);
    const y = side === "top" ? clamp((style === "line" ? top : bounds.bottom) + gap + fontSize, minY, maxY)
      : clamp(bounds.top - gap, minY, maxY);
    return { tag: "text", text, width, side, top, bottom, fontSize, lineHeight, attrs: { x, y, fill: options.color,
      "font-size": fontSize, "font-weight": 700, "text-anchor": "middle",
      stroke: "var(--panel)", "stroke-width": 4, "stroke-linejoin": "round", "paint-order": "stroke",
      "pointer-events": "visiblePainted", "data-reference-index-label": options.boardId,
      "aria-label": "代表指数：" + index.label + " " + options.boardId, title: index.label + " " + options.boardId } };
  }
  function layoutReferenceLabels(labels) {
    const placed = Array(labels.length), rows = { top: [], bottom: [] };
    for (const entry of labels.map((label, index) => ({ label, index })).sort((a, b) => a.label.attrs.x - b.label.attrs.x || a.index - b.index)) {
      const { label } = entry, side = label.side === "bottom" ? "bottom" : "top";
      const minY = label.top + label.fontSize, maxY = Math.max(minY, label.bottom - 1);
      const baseY = clamp(label.attrs.y, minY, maxY), step = label.lineHeight || 16, direction = side === "top" ? 1 : -1;
      const maxRow = Math.max(0, Math.floor((side === "top" ? maxY - baseY : baseY - minY) / step));
      const left = label.attrs.x - label.width / 2;
      let row = 0;
      while (row < maxRow && rows[side][row] != null && left < rows[side][row] + 6) row++;
      // Extremely short panes can have more overlapping labels than vertical rows.  Keep the final
      // row inside the price pane rather than allowing text to be clipped by the SVG viewport.
      const y = clamp(baseY + direction * row * step, minY, maxY);
      rows[side][row] = Math.max(rows[side][row] ?? -Infinity, left + label.width);
      placed[entry.index] = { ...label, attrs: { ...label.attrs, y } };
    }
    return placed;
  }
  function referenceEventShape(style, { sourceType, panelBottom, change, boardId, indexName, labelLeft, labelRight, ...options }) {
    const industry = sourceType === "industry";
    const rootBottom = options.bottom;
    const index = !industry && referenceIndexMarker(boardId, indexName);
    const withLabel = shape => {
      if (!index) return shape;
      shape.labelMark = referenceLabelMark(index, shape, style, { ...options, boardId }, panelBottom, labelLeft, labelRight);
      return shape;
    };
    if (style === "arrow" && Number.isFinite(change) && change !== 0) options = { ...options, up: change > 0 };
    if (style === "bar") {
      const bottom = Number.isFinite(panelBottom) ? panelBottom : options.bottom;
      if (!Number.isFinite(change) || change === 0) return null;
      const shape = eventShape(style, { ...options, bottom, value: change, hollow: !industry });
      if (industry) { shape.attrs["fill-opacity"] = .5; shape.attrs["stroke-opacity"] = .5; }
      return withLabel(shape);
    }
    if (industry) {
      const paneBottom = Number.isFinite(panelBottom) ? panelBottom : options.bottom;
      if (style === "line") {
        const span = signedMarkerSpan(change, { top: options.top, bottom: paneBottom });
        if (!span) return null;
        options = { ...options, ...span };
      } else if (Number.isFinite(change) && change !== 0) {
        const offset = Number.isFinite(options.y) ? options.y - options.top : (options.size ?? 5) + 2;
        options = { ...options, up: change > 0, y: change > 0 ? paneBottom - offset : options.top + offset };
      }
    }
    const shape = eventShape(style, { ...options, hollow: !industry, dash: !industry });
    if (style === "line") {
      shape.attrs["stroke-width"] = industry ? 2 : 1.25;
      if (industry) shape.attrs["stroke-opacity"] = .5;
      const mark = industry ? "行" : index?.mark;
      if (mark) shape.rootMark = { tag: "text", text: mark, attrs: {
        x: options.x, y: rootBottom - (industry ? 18 : 4), fill: options.color, "font-size": 11, "font-weight": 700,
        "text-anchor": "middle", stroke: "var(--panel)", "stroke-width": 3, "stroke-linejoin": "round", "paint-order": "stroke",
        "pointer-events": "none", "data-reference-root-board": boardId || "", "data-reference-root-type": industry ? "industry" : "index",
        "aria-label": (industry ? "行业" : index.label + " " + boardId) + "竖线底部标识：" + mark
      } };
    }
    return withLabel(shape);
  }
  function normalizeEvents(value) {
    if (!value || typeof value.enabled !== "boolean" || typeof value.metric !== "string" || !/^[a-zA-Z]+(?::\d+)?$/.test(value.metric)
      || !Array.isArray(value.lookbacks) || !value.lookbacks.length || value.lookbacks.some(n => !Object.hasOwn(recordOpacities, n) || !Number.isInteger(n))
      || !Array.isArray(value.types) || value.types.some(key => !Object.hasOwn(eventTypes, key))) throw new Error("指标事件标记设置无效。");
    return { enabled: value.enabled, metric: value.metric, lookbacks: [...new Set(value.lookbacks)].sort((a, b) => a - b), types: [...new Set(value.types)] };
  }
  function normalizeRecords(value) {
    if (!value || typeof value.enabled !== "boolean" || !Array.isArray(value.periods)
      || value.periods.some(period => !Object.hasOwn(recordOpacities, period) || !Number.isInteger(period))
      || !Array.isArray(value.types) || value.types.some(type => !Object.hasOwn(recordTypes, type))) {
      throw new Error("日背景设置无效；周期可选3、5、10、20、30、60、120、240个交易日。");
    }
    const priceRanges = value.priceRanges === undefined ? priceRangeDefaults() : value.priceRanges;
    if (!priceRanges || ["high", "low"].some(type => !priceRanges[type]
      || !Number.isInteger(priceRanges[type].min) || !Number.isInteger(priceRanges[type].max)
      || priceRanges[type].min < 1 || priceRanges[type].max > recordRangeMax || priceRanges[type].min > priceRanges[type].max)) {
      throw new Error("新高、新低范围须为1—" + recordRangeMax + "的整数，最小周期不得大于最大周期。");
    }
    const volumeRanges = value.volumeRanges === undefined ? (value.periods.length
      ? volumeRangeDefaults(Math.min(...value.periods), Math.max(...value.periods)) : volumeRangeDefaults()) : value.volumeRanges;
    if (!volumeRanges || ["volumeHigh", "volumeLow"].some(type => !volumeRanges[type]
      || !Number.isInteger(volumeRanges[type].min) || !Number.isInteger(volumeRanges[type].max)
      || volumeRanges[type].min < 1 || volumeRanges[type].max > recordRangeMax || volumeRanges[type].min > volumeRanges[type].max)) {
      throw new Error("天量、地量范围须为1—" + recordRangeMax + "的整数，最小周期不得大于最大周期。");
    }
    return { enabled: value.enabled && !(value.priceRanges === undefined && !value.periods.length),
      periods: [...new Set(value.periods)].sort((a, b) => a - b),
      types: [...new Set(value.types)].filter(type => value.volumeRanges !== undefined || value.periods.length || !type.startsWith("volume")),
      priceRanges: Object.fromEntries(["high", "low"].map(type => [type, { min: priceRanges[type].min, max: priceRanges[type].max }])),
      volumeRanges: Object.fromEntries(["volumeHigh", "volumeLow"].map(type => [type, { min: volumeRanges[type].min, max: volumeRanges[type].max }])) };
  }
  function normalizeSettings(value) {
    const selectedChipLines = value?.chipLines === undefined ? Object.keys(chipLines) : value.chipLines;
    const chipSource = value?.chipSource ?? "local", chipLookback = value?.chipLookback ?? 120;
    if (!["local", "tushare"].includes(chipSource) || ![20, 60, 120, 240].includes(chipLookback)) throw new Error("筹码来源或估算窗口无效。");
    if (!Array.isArray(selectedChipLines) || selectedChipLines.some(key => !Object.hasOwn(chipLines, key))) throw new Error("筹码线显示设置无效。");
    if (!value || !Array.isArray(value.overlays) || value.overlays.some(key => !Object.hasOwn(overlayNames, key))
      || !Object.hasOwn(subNames, value.subIndicator) || !Object.hasOwn(colorNames, value.colorMode)) {
      throw new Error("图表指标设置无效。");
    }
    const priceSources = parameters.normalizePriceSources(value.priceSources);
    const colorStyle = value.colorStyle === undefined ? "segments" : value.colorStyle;
    if (!["segments", "whole"].includes(colorStyle)) throw new Error("普通配色须选择跨基准分段着色或按所选价格整根着色。");
    const legacyTrend = openingTrendModes[value.colorMode];
    const openingTrends = normalizeOpeningTrends(legacyTrend ? [legacyTrend] : value.openingTrends);
    const colorMode = legacyTrend ? "openingTrend" : value.colorMode;
    const volumePatternColor = normalizeVolumePatternColor(value.volumePatternColor);
    const amplitudeChangeColor = normalizeAmplitudeChangeColor(value.amplitudeChangeColor);
    const colorMaPeriod = normalizeColorMaPeriod(value.colorMaPeriod);
    const colorBodyChangePeriods = normalizeColorBodyChangePeriods(value.colorBodyChangePeriods);
    const colorRegressionPeriod = normalizeColorRegressionPeriod(value.colorRegressionPeriod);
    const colorRegressionBasis = normalizeColorRegressionBasis(value.colorRegressionBasis);
    const gapColorSpan = normalizeGapColorSpan(value.gapColorSpan);
    const extremaColorComparison = value.extremaColorComparison === undefined ? "sameField" : value.extremaColorComparison;
    if (!["sameField", "crossField"].includes(extremaColorComparison)) throw new Error("极值配色口径须选择同类价格或整根突破。");
    const priceVolumeColorPrice = value.priceVolumeColorPrice === undefined ? "highLow" : value.priceVolumeColorPrice;
    if (!["highLow", "close"].includes(priceVolumeColorPrice)) throw new Error("价量配色价格口径须选择最高／最低价或收盘价。");
    const candleStyle = value.candleStyle === undefined ? "solid" : value.candleStyle;
    if (typeof candleStyle !== "string" || !Object.hasOwn(candleStyleNames, candleStyle)) throw new Error("K线样式须选择实心、阳空阴实或全空心。");
    const showBackgroundBlocks = value.showBackgroundBlocks === undefined ? true : value.showBackgroundBlocks;
    if (typeof showBackgroundBlocks !== "boolean") throw new Error("背景色块显示设置须为开启或关闭。");
    const showGaps = value.showGaps === undefined ? showBackgroundBlocks : value.showGaps;
    if (typeof showGaps !== "boolean") throw new Error("缺口显示设置须为开启或关闭。");
    const gapLimit = value.gapLimit === undefined ? 20 : value.gapLimit;
    if (!gapLimits.includes(gapLimit)) throw new Error("缺口显示数量须选择5、10、20、50或全部。");
    const subDisplay = value.subDisplay === undefined ? { references: true, states: true } : value.subDisplay;
    if (!subDisplay || typeof subDisplay.references !== "boolean" || typeof subDisplay.states !== "boolean") throw new Error("副图显示设置无效。");
    const filter = value.changeAmplitudeFilter === undefined ? { change: 0, amplitude: 0 } : value.changeAmplitudeFilter;
    if (!filter || typeof filter !== "object" || Array.isArray(filter)
      || Object.keys(filter).some(key => !["change", "amplitude"].includes(key))
      || ["change", "amplitude"].some(key => !Number.isFinite(filter[key]) || filter[key] < 0)) {
      throw new Error("涨跌幅及振幅阈值须为非负有限数，单位为%。");
    }
    const markerStyle = value.markerStyle ?? "line";
    if (typeof markerStyle !== "string" || !Object.hasOwn(markerStyleNames, markerStyle)) throw new Error("事件标记样式须选择三角、竖线、圆点、菱形、方块、箭头或短柱。");
    if (value.markerStyles !== undefined && (!value.markerStyles || typeof value.markerStyles !== "object" || Array.isArray(value.markerStyles)
      || Object.entries(value.markerStyles).some(([kind, style]) => (kind !== "statistics" && !Object.hasOwn(markerKinds, kind)) || typeof style !== "string" || !Object.hasOwn(markerStyleNames, style)))) {
      throw new Error("分类事件标记样式无效；每类须选择三角、竖线、圆点、菱形、方块、箭头或短柱。");
    }
    const markerStyles = Object.fromEntries(Object.keys(markerKinds).map(kind => [kind, markerStyleFor(value, kind)]));
    let subPanes, activeSubPane;
    if (value.subPanes !== undefined && value.version >= 4) {
      if (!Array.isArray(value.subPanes) || value.subPanes.length !== 9 || !Number.isInteger(value.activeSubPane)
        || value.activeSubPane < 1 || value.activeSubPane > 9) throw new Error("须配置固定9个副图，编辑编号须为1—9。");
      subPanes = value.subPanes.map(normalizeSubPane); activeSubPane = value.activeSubPane;
    } else {
      subPanes = defaultSubPanes().map(pane => ({ ...pane, visible: false }));
      activeSubPane = subPaneOrder.indexOf(value.subIndicator) + 1 || 9;
      subPanes[activeSubPane - 1] = normalizeSubPane({ ...value, ...parameters.migrate(value), version: 3, visible: true });
    }
    return { version: 4, priceSources, colorStyle, ...parameters.migrate(value), overlays: [...new Set(value.overlays)], chipLines: [...new Set(selectedChipLines)], chipSource, chipLookback,
      subPanes, activeSubPane, volumePatternColor, amplitudeChangeColor,
      listBaselineDate: subPanes[activeSubPane - 1].listBaselineDate ?? null,
      listPriceStats: subPanes[activeSubPane - 1].listPriceStats,
      listThresholdStats: subPanes[activeSubPane - 1].listThresholdStats,
      subIndicator: value.subIndicator, colorMode, colorBodyChangePeriods, colorMaPeriod, colorRegressionPeriod, colorRegressionBasis, gapColorSpan, extremaColorComparison, priceVolumeColorPrice, openingTrends, candleStyle, showBackgroundBlocks, showGaps, gapLimit,
      subDisplay: { references: subDisplay.references, states: subDisplay.states },
      cursorCloseLine: value.cursorCloseLine !== false, windowCloseLine: value.windowCloseLine !== false,
      priceLevels: normalizePriceLevels(value.priceLevels),
      changeAmplitudeCompare: normalizeChangeAmplitudeCompare(value.changeAmplitudeCompare), changeAmplitudeRanking: normalizeChangeAmplitudeRanking(value.changeAmplitudeRanking), changeAmplitudeHighlight: value.changeAmplitudeHighlight !== false,
      bodyChangePeriods: normalizeBodyChangePeriods(value.bodyChangePeriods), changeAmplitudePeriods: normalizeChangeAmplitudePeriods(value.changeAmplitudePeriods),
      changeAmplitudeFilter: { change: filter.change, amplitude: filter.amplitude },
      changeAmplitudeTop: normalizeTopFilter(value.changeAmplitudeTop), rangeReturnTop: normalizeTopFilter(value.rangeReturnTop),
      records: normalizeRecords(value.records === undefined ? recordDefaults() : value.records), markerStyle, markerStyles,
      events: normalizeEvents(value.events === undefined ? eventDefaults() : value.events) };
  }
  const finite = Number.isFinite;
  function checkPeriod(period, minimum = 1) {
    if (!Number.isInteger(period) || period < minimum || period > 12000) throw new RangeError("指标周期无效。");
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
  function recordOpacity(period) {
    const stops = Object.keys(recordOpacities).map(Number);
    if (period <= stops[0]) return recordOpacities[stops[0]];
    for (let i = 1; i < stops.length; i++) if (period <= stops[i]) {
      const left = stops[i - 1], right = stops[i];
      return recordOpacities[left] + (recordOpacities[right] - recordOpacities[left]) * (period - left) / (right - left);
    }
    return recordOpacities[stops.at(-1)];
  }
  function recordHeightRatio(period, { min, max }, minimumRatio = .1, maximumRatio = .5) {
    if (min === max) return maximumRatio;
    minimumRatio = Math.min(maximumRatio, minimumRatio);
    return minimumRatio + (maximumRatio - minimumRatio) * Math.max(0, Math.min(1, (period - min) / (max - min)));
  }
  const recordUnit = period => ({ day: "日", week: "周", month: "月", cycle: "段" }[period] || "根");
  // Nearest equal-or-more-extreme predecessors bound the strict record length.
  function priceRecords(bars, rawSettings = recordDefaults(), times = dayTimes, priceSettings = {}) {
    const prices = { high: parameters.priceValues(bars, priceSettings, "recordHigh"), low: parameters.priceValues(bars, priceSettings, "recordLow") };
    const settings = normalizeRecords(rawSettings);
    const result = bars.map(() => ({ high: null, low: null, limited: { high: false, low: false } }));
    if (!settings.enabled) return result;
    const stacks = { high: [], low: [] };
    const start = { high: 0, low: 0 };
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i], previous = bars[i - 1];
      const contiguous = !previous || (bar.adjacent !== undefined ? bar.adjacent : times.length === 1
        ? previous.date < bar.date : (previous.date === bar.date ? times.indexOf(bar.time) === times.indexOf(previous.time) + 1
          : previous.date < bar.date && previous.time === times.at(-1) && bar.time === times[0]));
      if (!contiguous) { stacks.high.length = stacks.low.length = 0; start.high = start.low = i; }
      if (![bar.h, bar.l, bar.c, bar.v].every(finite) || bar.h < bar.l || bar.v < 0 || !times.includes(bar.time)) {
        stacks.high.length = stacks.low.length = 0; start.high = start.low = i + 1; continue;
      }
      for (const [type, field] of [["high", "h"], ["low", "l"]]) {
        if (!settings.types.includes(type)) continue;
        const stack = stacks[type], range = settings.priceRanges[type], values = prices[type];
        if (!finite(values[i])) { stack.length = 0; start[type] = i + 1; continue; }
        while (stack.length && (type === "high" ? values[stack.at(-1)] < values[i] : values[stack.at(-1)] > values[i])) stack.pop();
        const length = i - (stack.at(-1) ?? start[type] - 1) - 1;
        if (length >= range.min) {
          result[i][type] = Math.min(length, range.max);
          result[i].limited[type] = !stack.length && length < range.max;
        }
        stack.push(i);
      }
    }
    return result;
  }
  // A daily annotation requires every expected slot, with no duplicate observations.
  function completeRecordDays(bars, times) {
    const grouped = new Map();
    for (const bar of bars) {
      if (typeof bar.date !== "string") continue;
      if (!grouped.has(bar.date)) grouped.set(bar.date, []);
      grouped.get(bar.date).push(bar);
    }
    return [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => {
      const observed = new Set(rows.map(row => row.time));
      const volume = rows.reduce((sum, row) => sum + row.v, 0);
      const complete = rows.length === times.length && times.every(time => observed.has(time))
        && finite(volume) && rows.every(row => [row.h, row.l, row.c, row.v].every(finite) && row.h >= row.l && row.v >= 0);
      return { date, complete, high: complete ? Math.max(...rows.map(row => row.h)) : null,
        low: complete ? Math.min(...rows.map(row => row.l)) : null,
        volume: complete ? volume : null };
    });
  }
  // Preserve the fixed-window export for callers of the original daily records API.
  function dailyRecords(bars, rawSettings = recordDefaults(), times = dayTimes) {
    const settings = normalizeRecords(rawSettings), result = new Map();
    if (!settings.enabled || !settings.periods.length || !settings.types.length) return result;
    const days = completeRecordDays(bars, times);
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
  function dailyVolumeRecords(bars, rawSettings = recordDefaults(), times = dayTimes) {
    const settings = normalizeRecords(rawSettings), result = new Map();
    const types = settings.types.filter(type => type.startsWith("volume"));
    if (!settings.enabled || !types.length) return result;
    const days = completeRecordDays(bars, times), stacks = { volumeHigh: [], volumeLow: [] };
    let start = 0;
    days.forEach((day, i) => {
      if (!day.complete) { stacks.volumeHigh.length = stacks.volumeLow.length = 0; start = i + 1; return; }
      const triggers = { volumeHigh: null, volumeLow: null, limited: { volumeHigh: false, volumeLow: false } };
      for (const type of types) {
        const stack = stacks[type], range = settings.volumeRanges[type];
        while (stack.length && (type === "volumeHigh" ? days[stack.at(-1)].volume < day.volume : days[stack.at(-1)].volume > day.volume)) stack.pop();
        const length = i - (stack.at(-1) ?? start - 1) - 1;
        if (length >= range.min) {
          triggers[type] = Math.min(length, range.max);
          triggers.limited[type] = !stack.length && length < range.max;
        }
        stack.push(i);
      }
      if (types.some(type => triggers[type] !== null)) result.set(day.date, triggers);
    });
    return result;
  }
  // Center sums on an observed price and rebase once per window. This keeps
  // decimal-price precision without allocating or scanning each long window.
  function rollingMoments(values, period, calculate) {
    checkPeriod(period);
    const result = Array(values.length).fill(null);
    let count = 0, origin = 0, sum = 0, squares = 0, weighted = 0;
    for (let i = 0; i < values.length; i++) {
      if (!finite(values[i])) { count = sum = squares = weighted = 0; continue; }
      if (!count) origin = values[i];
      if (count >= period) {
        const outgoing = values[i - period] - origin;
        weighted -= sum; sum -= outgoing; squares -= outgoing * outgoing;
      }
      const offset = values[i] - origin;
      sum += offset; squares += offset * offset; weighted += Math.min(++count, period) * offset;
      if (count < period) continue;
      if (count % period === 0) {
        origin = values[i - period + 1]; sum = squares = weighted = 0;
        for (let j = 0; j < period; j++) {
          const delta = values[i - period + 1 + j] - origin;
          sum += delta; squares += delta * delta; weighted += (j + 1) * delta;
        }
      }
      result[i] = calculate(origin, sum, squares, weighted);
    }
    return result;
  }
  const sma = (values, period) => rollingMoments(values, period, (origin, sum) => origin + sum / period);
  const wma = (values, period) => rollingMoments(values, period, (origin, sum, squares, weighted) => origin + weighted / (period * (period + 1) / 2));
  const rollingSum = (values, period) => sma(values, period).map(value => finite(value) ? value * period : null);
  function rollingExtreme(values, period, highest) {
    checkPeriod(period);
    const result = Array(values.length).fill(null), queue = [];
    let head = 0, count = 0;
    for (let i = 0; i < values.length; i++) {
      if (!finite(values[i])) { head = count = queue.length = 0; continue; }
      while (queue.length > head && (highest ? values[queue.at(-1)] <= values[i] : values[queue.at(-1)] >= values[i])) queue.pop();
      queue.push(i);
      while (queue[head] <= i - period) head++;
      if (++count >= period) result[i] = values[queue[head]];
    }
    return result;
  }
  function vwma(bars, period) {
    const valid = bar => finite(bar.c) && bar.c > 0 && finite(bar.v) && bar.v >= 0;
    const volumes = rollingSum(bars.map(bar => valid(bar) ? bar.v : null), period);
    const costs = rollingSum(bars.map(bar => valid(bar) ? bar.c * bar.v : null), period);
    return volumes.map((volume, i) => finite(volume) && volume > 0 ? costs[i] / volume : null);
  }
  function chipRecords(bars, rows, period) {
    const byDate = new Map(rows.map(row => [row.date, row]));
    const daily = ["day", "week", "month"].includes(period);
    return bars.map(bar => {
      const date = daily ? bar.date : bar.previousCloseDate;
      if (!date || (!daily && date >= bar.date)) return null;
      return byDate.get(date) || null;
    });
  }
  function bias(values, period) {
    return sma(values, period).map((average, i) => finite(average) && average !== 0 ? (values[i] / average - 1) * 100 : null);
  }
  function atr(bars, period = 14) {
    checkPeriod(period);
    let average = null, sum = 0, count = 0;
    return bars.map((bar, i) => {
      if (![bar.h, bar.l, bar.c].every(finite)) { average = null; sum = count = 0; return null; }
      const previous = i ? bars[i - 1].c : bar.previousPeriodClose ?? bar.previousClose;
      const range = Math.max(bar.h - bar.l, finite(previous) ? Math.abs(bar.h - previous) : 0, finite(previous) ? Math.abs(bar.l - previous) : 0);
      if (average === null) {
        sum += range;
        if (++count < period) return null;
        average = sum / period;
      } else average = (average * (period - 1) + range) / period;
      return average;
    });
  }
  function supertrend(bars, period = 10, multiplier = 3) {
    const ranges = atr(bars, period), line = [], direction = [];
    let upper = null, lower = null, previousLine = null, previousClose = null;
    bars.forEach((bar, i) => {
      if (!finite(ranges[i])) { upper = lower = previousLine = previousClose = null; line.push(null); direction.push(null); return; }
      const middle = (bar.h + bar.l) / 2, basicUpper = middle + multiplier * ranges[i], basicLower = middle - multiplier * ranges[i];
      const previousUpper = upper;
      upper = upper === null || basicUpper < upper || previousClose > upper ? basicUpper : upper;
      lower = lower === null || basicLower > lower || previousClose < lower ? basicLower : lower;
      const up = previousLine !== null && (previousLine === previousUpper ? bar.c > upper : bar.c >= lower);
      previousLine = up ? lower : upper; previousClose = bar.c;
      line.push(previousLine); direction.push(up ? 1 : -1);
    });
    return { line, direction };
  }
  function chandelier(bars, period = 22, atrPeriod = 14, multiplier = 3) {
    checkPeriod(period);
    const ranges = atr(bars, atrPeriod);
    const highs = rollingExtreme(bars.map(bar => [bar.h, bar.l, bar.c].every(finite) && bar.h >= bar.l ? bar.h : null), period, true);
    return highs.map((high, i) => finite(high) && finite(ranges[i]) ? high - multiplier * ranges[i] : null);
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
  function dema(values, period) {
    const first = ema(values, period), second = ema(first, period);
    return first.map((value, i) => finite(second[i]) ? 2 * value - second[i] : null);
  }
  function tema(values, period) {
    const first = ema(values, period), second = ema(first, period), third = ema(second, period);
    return first.map((value, i) => finite(third[i]) ? 3 * value - 3 * second[i] + third[i] : null);
  }
  function hma(values, period) {
    checkPeriod(period);
    const half = wma(values, Math.max(1, Math.round(period / 2))), full = wma(values, period);
    return wma(full.map((value, i) => finite(value) && finite(half[i]) ? 2 * half[i] - value : null), Math.max(1, Math.round(Math.sqrt(period))));
  }
  function bbi(values, periods = [3, 6, 12, 24]) {
    const averages = periods.map(period => sma(values, period));
    return values.map((_, i) => averages.every(line => finite(line[i])) ? mean(averages.map(line => line[i])) : null);
  }
  function donchian(bars, period = 20) {
    const valid = bar => [bar.h, bar.l].every(finite) && bar.h >= bar.l;
    const highs = rollingExtreme(bars.map(bar => valid(bar) ? bar.h : null), period, true);
    const lows = rollingExtreme(bars.map(bar => valid(bar) ? bar.l : null), period, false);
    // Shift the channel one bar so a current breakout can exceed its prior range.
    const upper = highs.map((_, i) => valid(bars[i]) && i ? highs[i - 1] : null);
    const lower = lows.map((_, i) => valid(bars[i]) && i ? lows[i - 1] : null);
    return { upper, lower, middle: upper.map((value, i) => finite(value) && finite(lower[i]) ? (value + lower[i]) / 2 : null) };
  }
  function wilder(values, period) {
    checkPeriod(period);
    let average = null, sum = 0, count = 0;
    return values.map(value => {
      if (!finite(value)) { average = null; sum = count = 0; return null; }
      if (average === null) {
        sum += value;
        if (++count < period) return null;
        average = sum / period;
      } else average = (average * (period - 1) + value) / period;
      return average;
    });
  }
  function dmi(bars, period = 14) {
    checkPeriod(period);
    const ranges = [], plus = [], minus = [];
    let previous = null;
    bars.forEach(bar => {
      if (![bar.h, bar.l, bar.c].every(finite) || bar.h < bar.l) {
        previous = null; ranges.push(null); plus.push(null); minus.push(null); return;
      }
      if (!previous) { ranges.push(null); plus.push(null); minus.push(null); }
      else {
        const up = bar.h - previous.h, down = previous.l - bar.l;
        ranges.push(Math.max(bar.h - bar.l, Math.abs(bar.h - previous.c), Math.abs(bar.l - previous.c)));
        plus.push(up > 0 && up > down ? up : 0);
        minus.push(down > 0 && down > up ? down : 0);
      }
      previous = bar;
    });
    const range = wilder(ranges, period), positive = wilder(plus, period), negative = wilder(minus, period);
    const pdi = range.map((value, i) => finite(value) ? value === 0 ? 0 : 100 * positive[i] / value : null);
    const mdi = range.map((value, i) => finite(value) ? value === 0 ? 0 : 100 * negative[i] / value : null);
    const dx = pdi.map((value, i) => finite(value) ? value + mdi[i] === 0 ? 0 : 100 * Math.abs(value - mdi[i]) / (value + mdi[i]) : null);
    const adx = wilder(dx, period), valid = [];
    let count = 0;
    adx.forEach(value => valid.push(count = finite(value) ? count + 1 : 0));
    const adxr = adx.map((value, i) => valid[i] > period ? (value + adx[i - period]) / 2 : null);
    return { pdi, mdi, adx, adxr };
  }
  function momentum(values, period = 12, percentage = false) {
    checkPeriod(period);
    let valid = 0;
    return values.map((value, i) => {
      valid = finite(value) ? valid + 1 : 0;
      if (valid <= period) return null;
      const previous = values[i - period];
      return percentage ? previous === 0 ? null : (value / previous - 1) * 100 : value - previous;
    });
  }
  const roc = (values, period = 12) => momentum(values, period, true);
  const mtm = (values, period = 12) => momentum(values, period);
  function trix(values, period = 12, signalPeriod = 9) {
    const triple = ema(ema(ema(values, period), period), period), valuesTrix = roc(triple, 1);
    return { trix: valuesTrix, signal: ema(valuesTrix, signalPeriod) };
  }
  function mfi(bars, period = 14) {
    checkPeriod(period);
    const positive = [], negative = [], volumes = [];
    let previous = null;
    bars.forEach(bar => {
      if (![bar.h, bar.l, bar.c, bar.v].every(finite) || bar.h < bar.l || bar.c <= 0 || bar.v < 0) {
        previous = null; positive.push(null); negative.push(null); volumes.push(null); return;
      }
      const typical = (bar.h + bar.l + bar.c) / 3, flow = typical * bar.v;
      positive.push(previous === null ? null : typical > previous ? flow : 0);
      negative.push(previous === null ? null : typical < previous ? flow : 0);
      volumes.push(previous === null ? null : bar.v);
      previous = typical;
    });
    const plus = rollingSum(positive, period), minus = rollingSum(negative, period), volume = rollingSum(volumes, period);
    return plus.map((value, i) => !finite(value) || !volume[i] ? null : value + minus[i] === 0 ? 50 : 100 * value / (value + minus[i]));
  }
  function cmf(bars, period = 20) {
    checkPeriod(period);
    const valid = bar => [bar.h, bar.l, bar.c, bar.v].every(finite) && bar.h >= bar.l && bar.v >= 0;
    const volume = bars.map(bar => valid(bar) ? bar.v : null);
    const flow = bars.map(bar => valid(bar) ? (bar.h === bar.l ? 0 : ((bar.c - bar.l) - (bar.h - bar.c)) / (bar.h - bar.l)) * bar.v : null);
    const totalVolume = rollingSum(volume, period), totalFlow = rollingSum(flow, period);
    return totalVolume.map((value, i) => finite(value) && value > 0 ? totalFlow[i] / value : null);
  }
  function psy(values, period = 12) {
    checkPeriod(period);
    const advances = values.map((value, i) => i && finite(value) && finite(values[i - 1]) ? Number(value > values[i - 1]) : null);
    return sma(advances, period).map(value => finite(value) ? value * 100 : null);
  }
  function regression(values, period) {
    checkPeriod(period, 2);
    const center = (period - 1) / 2, denominator = period * (period * period - 1) / 12;
    return rollingMoments(values, period, (origin, sum, squares, weighted) =>
      origin + sum / period + (weighted - (center + 1) * sum) / denominator * center);
  }
  function boll(values, period = 20) {
    const moments = rollingMoments(values, period, (origin, sum, squares) => ({ middle: origin + sum / period,
      deviation: Math.sqrt(Math.max(0, squares / period - (sum / period) ** 2)) }));
    const middle = moments.map(value => value?.middle ?? null), deviation = moments.map(value => value?.deviation ?? null);
    return { middle, upper: middle.map((value, i) => value === null ? null : value + 2 * deviation[i]),
      lower: middle.map((value, i) => value === null ? null : value - 2 * deviation[i]) };
  }
  function macd(values, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
    const fast = ema(values, fastPeriod), slow = ema(values, slowPeriod);
    const dif = fast.map((value, i) => finite(value) && finite(slow[i]) ? value - slow[i] : null);
    const dea = ema(dif, signalPeriod);
    return { dif, dea, histogram: dif.map((value, i) => finite(value) && finite(dea[i]) ? 2 * (value - dea[i]) : null) };
  }
  function kdj(bars, period = 9, kPeriod = 3, dPeriod = 3) {
    [period, kPeriod, dPeriod].forEach(value => checkPeriod(value));
    const k = Array(bars.length).fill(null), d = [...k], j = [...k];
    const validBar = bar => [bar.h, bar.l, bar.c].every(finite);
    const highs = rollingExtreme(bars.map(bar => validBar(bar) ? bar.h : null), period, true);
    const lows = rollingExtreme(bars.map(bar => validBar(bar) ? bar.l : null), period, false);
    let previousK = 50, previousD = 50, valid = 0;
    bars.forEach((bar, i) => {
      if (![bar.h, bar.l, bar.c].every(finite)) { valid = 0; previousK = previousD = 50; return; }
      if (++valid < period) return;
      const high = highs[i], low = lows[i];
      const rsv = high === low ? 50 : (bar.c - low) / (high - low) * 100;
      k[i] = previousK = ((kPeriod - 1) * previousK + rsv) / kPeriod;
      d[i] = previousD = ((dPeriod - 1) * previousD + previousK) / dPeriod;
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
    const valid = bar => [bar.h, bar.l, bar.c].every(finite);
    const highs = rollingExtreme(bars.map(bar => valid(bar) ? bar.h : null), period, true);
    const lows = rollingExtreme(bars.map(bar => valid(bar) ? bar.l : null), period, false);
    return bars.map((bar, i) => !finite(highs[i]) ? null : highs[i] === lows[i] ? -50 : (bar.c - highs[i]) / (highs[i] - lows[i]) * 100);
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
  function subStates(sub, bars, times = dayTimes) {
    const lines = sub.lines, first = lines[0];
    const adjacent = i => {
      if (!i) return false;
      const before = bars[i - 1], current = bars[i];
      if (!before.date || !current.date || !before.time || !current.time) return true;
      return before.date === current.date ? times.indexOf(before.time) >= 0 && times.indexOf(current.time) === times.indexOf(before.time) + 1
        : before.time === times.at(-1) && current.time === times[0];
    };
    return bars.map((bar, i) => {
      const labels = [], metrics = [], value = first?.values[i];
      const cross = (left, right) => {
        if (!adjacent(i) || !left || !right || ![left.values[i - 1], right.values[i - 1], left.values[i], right.values[i]].every(finite)) return;
        const previous = left.values[i - 1] - right.values[i - 1], current = left.values[i] - right.values[i];
        if (previous <= 0 && current > 0) labels.push(left.label + "上穿" + right.label);
        else if (previous >= 0 && current < 0) labels.push(left.label + "下穿" + right.label);
      };
      const zone = (low, high, lower = "超卖区", upper = "超买区") => {
        if (finite(value)) labels.push(first.label + "：" + (value <= low ? lower : value >= high ? upper : "中间区"));
      };
      const zero = (current, label) => { if (finite(current)) labels.push(label + (current > 0 ? "在零轴上方" : current < 0 ? "在零轴下方" : "位于零轴")); };
      const directions = series => {
        const values = series.map(line => line.values[i]).filter(finite);
        if (values.length < 2) return;
        labels.push(values.every(n => n > 0) ? "有效周期同正" : values.every(n => n < 0) ? "有效周期同负"
          : values.every(n => n === 0) ? "有效周期均为零" : "有效周期分化");
      };
      if (sub.id === "volume") {
        const ratio = finite(bar.v) && bar.v >= 0 && finite(value) && value > 0 ? bar.v / value : null;
        metrics.push({ key: "volumeRatio", label: "量/" + first.label, value: ratio, unit: "倍" });
        if (finite(ratio)) labels.push(ratio > 1 ? "高于均量" : ratio < 1 ? "低于均量" : "等于均量");
      } else if (sub.id === "amount") {
        const ratio = finite(bar.amount) && bar.amount >= 0 && finite(value) && value > 0 ? bar.amount / value : null;
        metrics.push({ key: "amountRatio", label: "额/" + first.label, value: ratio, unit: "倍" });
        if (finite(ratio)) labels.push(ratio > 1 ? "高于均额" : ratio < 1 ? "低于均额" : "等于均额");
      } else if (sub.id === "macd") {
        cross(first, lines[1]);
        const current = sub.histogram[i], previous = sub.histogram[i - 1];
        zero(current, "MACD柱");
        if (adjacent(i) && finite(current) && finite(previous)) {
          if (previous <= 0 && current > 0) labels.push("MACD柱转正");
          else if (previous >= 0 && current < 0) labels.push("MACD柱转负");
          const change = Math.abs(current) - Math.abs(previous);
          labels.push("柱绝对值" + (change > 0 ? "扩大" : change < 0 ? "缩小" : "持平"));
        }
      } else if (sub.id === "kdj") { cross(first, lines[1]); zone(20, 80); }
      else if (sub.id === "rsi") zone(30, 70);
      else if (sub.id === "wr") zone(-80, -20);
      else if (sub.id === "cci") zone(-100, 100, "≤−100", "≥100");
      else if (sub.id === "obv") cross(first, lines[1]);
      else if (sub.id === "atr") {
        metrics.push({ key: "atrPercent", label: "ATR/" + (sub.priceLabel || "收盘"), value: finite(value) && finite(bar.c) && bar.c > 0 ? value / bar.c * 100 : null, unit: "%" });
        if (adjacent(i) && finite(value) && finite(first.values[i - 1])) {
          const change = value - first.values[i - 1];
          labels.push("ATR" + (change > 0 ? "扩大" : change < 0 ? "缩小" : "持平"));
        }
      } else if (sub.id === "bias") directions(lines);
      else if (sub.id === "rangeReturn") directions(sub.histograms);
      else if (sub.id === "dmi") {
        cross(first, lines[1]);
        const adx = lines[2].values[i];
        if (finite(adx)) labels.push(adx < 20 ? "ADX低于20" : adx < 25 ? "ADX处于20—25" : "ADX≥25");
      } else if (["roc", "mtm", "trix"].includes(sub.id)) { cross(first, lines[1]); zero(value, first.label); }
      else if (sub.id === "psy") { cross(first, lines[1]); zone(25, 75, "≤25", "≥75"); }
      else if (sub.id === "mfi") zone(20, 80);
      else if (sub.id === "cmf") zone(-.05, .05, "≤−0.05", "≥0.05");
      return { labels, metrics };
    });
  }
  function colorLabelsForPeriod(period = "30") {
    const previous = { week: "上周", month: "上月", cycle: "上段" }[period] || "昨日";
    const current = { week: "本周", month: "本月", cycle: "本段" }[period] || "今日";
    return { previousClose: previous + "收盘", previousLow: previous + "最低价", previousHigh: previous + "最高价",
      previousOpen: previous + "开盘价", todayOpen: current + "开盘价", openVsPreviousOpen: current + "开盘比" + previous + "开盘",
      openVsPreviousClose: current + "开盘比" + previous + "收盘",
      firstHigh: "首根最高价", firstLow: "首根最低价", openingTrend: "开盘走势（多选）",
      aboveMa: "均线之上", regression: "回归线", gapContext: "跳空缺口", bodyChangeVsChange: "实体涨跌幅", amplitudeVsChange: "振幅大于涨幅", volumePattern: "量价形态",
      ...Object.fromEntries(Object.entries(priceLevelColorModes).map(([mode, value]) => [mode, value.label])),
      ...Object.fromEntries(Object.entries(extremaColorModes).map(([mode, value]) => [mode, value.label])),
      ...Object.fromEntries(Object.entries(stageColorModes).map(([mode, value]) => [mode, value.label])),
      ...Object.fromEntries(Object.entries(openingTrendModes).map(([mode, trend]) => [mode, openingTrendNames[trend]])) };
  }
  function colorNamesForPeriod(period = "30") {
    const labels = colorLabelsForPeriod(period);
    return Object.fromEntries(Object.keys(colorNames).map(mode => [mode, mode.startsWith("first") && ["week", "month", "cycle"].includes(period)
      ? (period === "cycle" ? "每个涨跌段" : period === "week" ? "周线每周" : "月线每月") + "仅一根K线，与" + labels.previousClose + "比较"
      : colorNames[mode].replaceAll("昨日", { week: "上周", month: "上月", cycle: "上段" }[period] || "昨日")
        .replaceAll("今日", { week: "本周", month: "本月", cycle: "本段" }[period] || "今日")
        .replaceAll("全天", { week: "本周", month: "本月", cycle: "本段" }[period] || "全天")]));
  }
  function stageColorReferences(bars, mode, rawRecords, times, period) {
    const { label, type, bullish } = stageColorModes[mode], settings = normalizeRecords(rawRecords);
    const range = settings.priceRanges[type];
    // Compute even short records for the cursor, independently of background visibility/types.
    const validPrice = bar => [bar.o, bar.h, bar.l, bar.c].every(value => finite(value) && value > 0)
      && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c);
    const prices = bars.map((bar, i) => ({ ...bar, c: validPrice(bar) ? bar.c : null,
      ...(period === "cycle" ? { time: "15:00", adjacent: bar.adjacent ?? (!i
        || bars[i - 1].date + bars[i - 1].time < bar.date + bar.time),
        ...(bar.cycle?.missingCount > 0 ? { c: null } : {}) } : {}) }));
    const records = priceRecords(prices, { ...settings, enabled: true, types: [type],
      priceRanges: { ...settings.priceRanges, [type]: { min: 1, max: range.max } } }, times);
    return bars.map((bar, i) => {
      const valid = validPrice(bar) && finite(bar.v) && bar.v >= 0 && !(bar.cycle?.missingCount > 0);
      const length = valid ? records[i][type] ?? 0 : null;
      return { value: valid ? bar.o : null, comparisonValue: valid ? bar.c : null, kind: mode, label,
        stageType: type, stageLength: length, stageLimited: records[i].limited[type], stageRange: { ...range },
        highlighted: length !== null && length >= range.min && (bullish ? bar.c > bar.o : bar.c < bar.o) };
    });
  }
  function colorBarsContiguous(previous, bar, times, period) {
    return !previous || (bar.adjacent !== undefined ? bar.adjacent
      : period === "cycle" ? previous.date + previous.time < bar.date + bar.time
        : times.length === 1 ? previous.date < bar.date
          : previous.date === bar.date ? times.indexOf(previous.time) >= 0 && times.indexOf(bar.time) === times.indexOf(previous.time) + 1
            : previous.date < bar.date && previous.time === times.at(-1) && bar.time === times[0]);
  }
  function validColorBar(bar, times, period) {
    return [bar.o, bar.h, bar.l, bar.c].every(value => finite(value) && value > 0)
      && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c)
      && finite(bar.v) && bar.v >= 0 && (period === "cycle" || times.includes(bar.time)) && !(bar.cycle?.missingCount > 0);
  }
  function priceLevelColorReferences(bars, mode, rawSettings, { times = dayTimes, period = "30", calendar = [], priceLevelCalculator = null } = {}) {
    const spec = priceLevelColorModes[mode], settings = normalizePriceLevels(rawSettings);
    if (["day", "week", "month", "cycle"].includes(period)) times = ["15:00"];
    const at = priceLevelCalculator || createPriceLevelCalculator(bars, { times, period, calendar });
    const days = new Map(calendar.map((date, i) => [date, i]));
    // The line calculator ends at i-1; the color also requires a clean span through i.
    let start = 0;
    return bars.map((bar, i) => {
      const previous = bars[i - 1], levels = at(i - 1, settings), value = levels.values[spec.level];
      const valid = bar && [bar.o, bar.h, bar.l, bar.c].every(price => finite(price) && price > 0)
        && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c)
        && (period === "cycle" || times.includes(bar.time)) && !(bar.cycle?.missingCount > 0);
      let adjacent = !previous || Boolean(bar && bar.adjacent !== false
        && colorBarsContiguous(previous, { ...bar, adjacent: undefined }, times, period));
      if (previous && !["week", "month", "cycle"].includes(period) && previous.date !== bar?.date
        && days.has(previous.date) && days.has(bar?.date)) adjacent &&= days.get(bar.date) === days.get(previous.date) + 1;
      if (!valid) start = i + 1;
      else if (!adjacent) start = i;
      const reason = !valid ? "本根行情无效或涨跌段不完整" : !previous ? "无上一根K线"
        : !adjacent ? "本根与上一根之间缺失交易日／时段或行情不连续"
        : levels.reason || (i - start < settings.lookback ? "回看区间存在无效行情或缺失交易日／时段"
          : value === null ? "无合格已确认波段" + (spec.level === "support" ? "低点" : "高点") : null);
      return { kind: "priceLevelBreak", mode, label: spec.label, level: spec.level, value,
        comparisonValue: finite(bar?.c) && bar.c > 0 ? bar.c : null,
        referenceIndex: i - 1, referenceDate: previous?.date ?? null, referenceTime: previous?.time ?? null,
        lookback: settings.lookback, confirmation: settings.confirmation, fixedColor: spec.color, reason,
        highlighted: !reason && (spec.direction === "down" ? bar.c < value : bar.c > value) };
    });
  }
  function amplitudeChangeReferences(bars, rawSettings, { times = dayTimes, period = "30", calendar = [] } = {}) {
    const settings = normalizeAmplitudeChangeColor(rawSettings), lookback = settings.periods[period] ?? 1;
    if (["day", "week", "month", "cycle"].includes(period)) times = ["15:00"];
    const completeCycle = bar => !(bar.cycle?.missingCount > 0)
      && ["Start", "End"].every(endpoint => bar.cycle?.["actual" + endpoint] === undefined
        || bar.cycle["actual" + endpoint] === bar.cycle[endpoint.toLowerCase()]);
    // Only real OHLC is required; volume and display price sources do not enter this rule.
    const valid = bars.map(bar => [bar.o, bar.h, bar.l, bar.c].every(price => finite(price) && price > 0)
      && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c)
      && (period === "cycle" || times.includes(bar.time)) && completeCycle(bar));
    const highs = bars.map((bar, i) => valid[i] ? bar.h : null), lows = bars.map((bar, i) => valid[i] ? bar.l : null);
    const compareHigh = rollingExtreme(highs, lookback, true), compareLow = rollingExtreme(lows, lookback, false);
    const positionHigh = rollingExtreme(highs, settings.positionPeriod, true), positionLow = rollingExtreme(lows, settings.positionPeriod, false);
    const calendarKey = date => {
      if (period === "month") return date.slice(0, 7);
      if (period !== "week") return date;
      const day = new Date(date + "T00:00:00Z");
      day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      return day.toISOString().slice(0, 10);
    };
    const baselines = changeBaselines(bars, period, times);
    const days = new Map([...new Set(calendar.map(calendarKey))].map((date, i) => [date, i]));
    const contiguous = bars.map((bar, i) => {
      const previous = bars[i - 1];
      let adjacent = !previous || bar.adjacent !== false
        && colorBarsContiguous(previous, { ...bar, adjacent: undefined }, times, period);
      if (previous && period !== "cycle" && previous.date !== bar.date) {
        const prior = calendarKey(previous.date), current = calendarKey(bar.date);
        if (days.has(prior) && days.has(current)) adjacent &&= days.get(current) === days.get(prior) + 1;
      }
      return adjacent;
    });
    let start = 0;
    return bars.map((bar, i) => {
      const firstIndex = i - lookback + 1, first = bars[firstIndex], adjacent = contiguous[i];
      if (!adjacent) start = i;
      if (!valid[i]) start = i + 1;
      const result = { kind: "amplitudeVsChange", label: "振幅大于涨幅", value: null, lookback,
        startDate: first?.date ?? null,
        start: first ? first.cycle?.labelStart || first.cycle?.start || first.periodStart || first.date + " " + first.time : null,
        end: bar.cycle?.end || bar.date + " " + bar.time, baseline: null,
        amplitudePct: null, changePct: null, absoluteChangePct: null, comparison: "missing",
        positionPeriod: settings.positionPeriod, position: null, rangeHigh: null, rangeLow: null,
        positionZone: null, highlighted: false, color: "#91a1b8", reasons: [], outcome: "" };
      const count = i - start + 1;
      if (!valid[i]) result.reasons.push(bar.cycle ? "涨跌段不完整或价格无效，历史中断" : "必要OHLC价格缺失或无效，历史中断");
      else {
        if (count < lookback) result.reasons.push("比较历史不足或区间行情中断（连续" + count + "/" + lookback + "根）");
        else {
          const baseline = baselines[firstIndex];
          // An intraday baseline must be the immediately preceding observed, continuous bar.
          const intradayGap = !["day", "week", "month", "cycle"].includes(period) && first.time !== times[0]
            && (firstIndex === 0 || !contiguous[firstIndex] || !valid[firstIndex - 1]);
          const periodGap = ["week", "month", "cycle"].includes(period) && !contiguous[firstIndex]
            || period === "cycle" && firstIndex > 0 && !completeCycle(bars[firstIndex - 1]);
          if (!finite(baseline) || baseline <= 0 || intradayGap || periodGap) result.reasons.push("首根前收基准缺失、无效或前序行情中断");
          else {
            result.baseline = baseline;
            result.changePct = (bar.c - baseline) / baseline * 100;
            result.absoluteChangePct = Math.abs(result.changePct);
            result.amplitudePct = (compareHigh[i] - compareLow[i]) / baseline * 100;
            if (![result.changePct, result.amplitudePct].every(Number.isFinite)) {
              result.changePct = result.absoluteChangePct = result.amplitudePct = null;
              result.reasons.push("比较数值无效");
            } else result.comparison = compareBodyChange(result.amplitudePct, result.absoluteChangePct);
          }
        }
        if (count < settings.positionPeriod) result.reasons.push("位置历史不足或区间行情中断（连续" + count + "/" + settings.positionPeriod + "根）");
        else {
          result.rangeHigh = positionHigh[i]; result.rangeLow = positionLow[i];
          if (result.rangeHigh === result.rangeLow) result.reasons.push("位置区间高低价相同，无法计算位置");
          else {
            result.position = (bar.c - result.rangeLow) / (result.rangeHigh - result.rangeLow) * 100;
            result.positionZone = result.position <= settings.lowThreshold ? "low" : result.position >= settings.highThreshold ? "high" : "middle";
          }
        }
      }
      if (!adjacent) result.reasons.unshift("缺失交易日／时段或行情不连续，历史重新积累");
      result.highlighted = !result.reasons.length && result.comparison === "greater" && settings.selected.includes(result.positionZone);
      if (result.highlighted) result.color = result.positionZone === "low" ? "#f16b73" : "#45c791";
      result.outcome = result.reasons.length ? result.reasons.join("；") + "（灰色）"
        : result.comparison !== "greater" ? "振幅未大于绝对涨跌幅（灰色）"
          : result.positionZone === "middle" ? "中间位置（灰色）"
            : !result.highlighted ? (result.positionZone === "low" ? "低位" : "高位") + "未勾选（灰色）"
              : "命中" + (result.positionZone === "low" ? "低位（固定红色）" : "高位（固定绿色）");
      return result;
    });
  }
  function volumePatternReferences(bars, rawSettings, times = dayTimes, period = "30") {
    const settings = normalizeVolumePatternColor(rawSettings), selected = new Set(settings.selected);
    if (["day", "week", "month", "cycle"].includes(period)) times = ["15:00"];
    const highs = [], lows = [];
    let highHead = 0, lowHead = 0, start = 0, volumeSum = 0;
    const reset = index => { highs.length = lows.length = 0; highHead = lowHead = 0; start = index; volumeSum = 0; };
    return bars.map((bar, i) => {
      const contiguous = colorBarsContiguous(bars[i - 1], bar, times, period);
      if (!contiguous) reset(i);
      const result = { kind: "volumePattern", label: "量价形态", value: null, position: null, rangeHigh: null, rangeLow: null,
        averageVolume: null, volumeRatio: null, bodyChangePct: null, lowerShadowPct: null, upperShadowPct: null,
        lowerShadowBodyRatio: null, upperShadowBodyRatio: null, matches: [], selectedMatches: [], finalPattern: null,
        highlighted: false, color: "#91a1b8", reasons: [], shadowReason: null,
        positionPeriod: settings.positionPeriod, volumePeriod: settings.volumePeriod };
      if (!validColorBar(bar, times, period)) {
        reset(i + 1);
        result.reasons.push(bar.cycle?.missingCount > 0 ? "涨跌段不完整，历史中断" : "行情缺失或无效，历史中断");
        return result;
      }
      while (highs.length > highHead && bars[highs.at(-1)].h <= bar.h) highs.pop();
      while (lows.length > lowHead && bars[lows.at(-1)].l >= bar.l) lows.pop();
      highs.push(i); lows.push(i);
      while (highs[highHead] <= i - settings.positionPeriod) highHead++;
      while (lows[lowHead] <= i - settings.positionPeriod) lowHead++;
      if (highHead > 2048) { highs.splice(0, highHead); highHead = 0; }
      if (lowHead > 2048) { lows.splice(0, lowHead); lowHead = 0; }
      const count = i - start + 1;
      if (count < settings.positionPeriod) result.reasons.push("位置历史不足（连续" + count + "/" + settings.positionPeriod + "根）");
      else {
        result.rangeHigh = bars[highs[highHead]].h; result.rangeLow = bars[lows[lowHead]].l;
        if (result.rangeHigh === result.rangeLow) result.reasons.push("区间高低价相同，位置无法计算");
        else result.position = (bar.c - result.rangeLow) / (result.rangeHigh - result.rangeLow) * 100;
      }
      if (count - 1 < settings.volumePeriod) result.reasons.push("此前均量历史不足（连续" + (count - 1) + "/" + settings.volumePeriod + "根）");
      else {
        result.averageVolume = volumeSum / settings.volumePeriod;
        if (result.averageVolume <= 0) result.reasons.push("此前均量为零，量比无法计算");
        else result.volumeRatio = bar.v / result.averageVolume;
      }
      const body = Math.abs(bar.c - bar.o), range = bar.h - bar.l;
      const lower = Math.min(bar.o, bar.c) - bar.l, upper = bar.h - Math.max(bar.o, bar.c);
      result.bodyChangePct = (bar.c - bar.o) / bar.o * 100;
      if (range > 0) { result.lowerShadowPct = lower / range * 100; result.upperShadowPct = upper / range * 100; }
      else result.shadowReason = "本根无振幅，不命中长影线";
      // A doji can have a long shadow; its shadow/body ratio is undefined, rather than Infinity.
      if (body > 0) { result.lowerShadowBodyRatio = lower / body; result.upperShadowBodyRatio = upper / body; }
      const shapes = { up: bar.c > bar.o, down: bar.c < bar.o,
        lower: range > 0 && lower >= body * settings.shadowBodyRatio && result.lowerShadowPct >= settings.shadowRangePct && lower > upper,
        upper: range > 0 && upper >= body * settings.shadowBodyRatio && result.upperShadowPct >= settings.shadowRangePct && upper > lower,
        stallDown: result.bodyChangePct >= -settings.stallDownPct && result.bodyChangePct <= 0,
        stallUp: result.bodyChangePct >= 0 && result.bodyChangePct <= settings.stallUpPct };
      if (result.position !== null && result.volumeRatio !== null) {
        for (const [key, spec] of Object.entries(volumePatterns)) {
          const positionHit = spec.position === "low" ? result.position <= settings.lowThreshold : result.position >= settings.highThreshold;
          const volumeHit = spec.volume === "expanded" ? result.volumeRatio >= settings.expansionRatio : result.volumeRatio <= settings.contractionRatio;
          if (positionHit && volumeHit && shapes[spec.shape]) result.matches.push(key);
        }
      }
      result.selectedMatches = result.matches.filter(key => selected.has(key));
      for (const key of result.selectedMatches) if (!result.finalPattern || volumePatterns[key].priority > volumePatterns[result.finalPattern].priority) result.finalPattern = key;
      result.highlighted = result.finalPattern !== null;
      if (result.highlighted) result.color = volumePatterns[result.finalPattern].color;
      if (!contiguous) result.reasons.unshift("缺时段或不连续行情，历史重新积累");
      volumeSum += bar.v;
      if (count > settings.volumePeriod) volumeSum -= bars[i - settings.volumePeriod].v;
      return result;
    });
  }
  // The stack holds historical extrema in monotone order. Binary search finds
  // the nearest blocker even when the current and historical fields differ.
  function extremaRecords(bars, { currentField, historyField = currentField, direction, range, times = dayTimes, period = "30" }) {
    const stack = [];
    let start = 0;
    const lower = direction === "low";
    return bars.map((bar, i) => {
      const contiguous = colorBarsContiguous(bars[i - 1], bar, times, period);
      if (!contiguous) { stack.length = 0; start = i; }
      const valid = validColorBar(bar, times, period);
      if (!valid) {
        stack.length = 0; start = i + 1;
        return { length: null, limited: false, hit: false, range: { ...range } };
      }
      let left = 0, right = stack.length;
      while (left < right) {
        const mid = (left + right) >>> 1, value = bars[stack[mid]][historyField];
        if (lower ? value <= bar[currentField] : value >= bar[currentField]) left = mid + 1;
        else right = mid;
      }
      const blocker = left ? stack[left - 1] : start - 1, length = Math.min(i - blocker - 1, range.max);
      while (stack.length && (lower ? bars[stack.at(-1)][historyField] >= bar[historyField]
        : bars[stack.at(-1)][historyField] <= bar[historyField])) stack.pop();
      stack.push(i);
      return { length, limited: !left && length < range.max, hit: length >= range.min, range: { ...range } };
    });
  }
  function extremaColorReferences(bars, mode, records, times, period, comparison, priceBasis) {
    const spec = extremaColorModes[mode], settings = normalizeRecords(records);
    const field = spec.volumeType && priceBasis === "close" ? "c" : spec.field;
    const historyField = !spec.volumeType && comparison === "crossField" ? spec.crossField : field;
    const price = extremaRecords(bars, { currentField: field, historyField, direction: spec.type,
      range: settings.priceRanges[spec.type], times, period });
    const volume = spec.volumeType ? extremaRecords(bars, { currentField: "v", direction: spec.type,
      range: settings.volumeRanges[spec.volumeType], times, period }) : null;
    return bars.map((bar, i) => ({ kind: mode, label: spec.label, fixedColor: spec.color, value: null,
      comparisonLabel: spec.volumeType ? priceBasis === "close" ? "收盘价" : "最高／最低价" : comparison === "crossField" ? "整根突破" : "同类价格",
      priceRecord: price[i], volumeRecord: volume?.[i] || null,
      highlighted: price[i].hit && (!volume || volume[i].hit) }));
  }
  function aboveMaColorReferences(bars, colorMaPeriod) {
    const maPeriod = normalizeColorMaPeriod(colorMaPeriod);
    const averages = sma(bars.map(bar => finite(bar.c) && bar.c > 0 ? bar.c : null), maPeriod);
    return bars.map((bar, i) => {
      const valid = [bar.o, bar.h, bar.l, bar.c].every(value => finite(value) && value > 0)
        && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c);
      return { value: valid ? bar.o : null, comparisonValue: valid ? bar.c : null, kind: "aboveMa", label: "均线之上",
        maValue: averages[i], maPeriod, highlighted: valid && finite(averages[i]) && bar.c > averages[i] && bar.c !== bar.o };
    });
  }
  function regressionRunStats(bars, values) {
    let previous = null;
    return bars.map((bar, i) => {
      const value = values[i];
      const valid = [bar.o, bar.h, bar.l, bar.c, value].every(price => finite(price) && price > 0)
        && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c);
      if (!valid) { previous = null; return null; }
      const equal = Math.abs(bar.c - value) <= 1e-12 * Math.max(1, Math.abs(bar.c), Math.abs(value));
      const direction = equal ? 0 : Math.sign(bar.c - value);
      if (!direction) { previous = null; return { direction: 0, count: 0, days: 0, startIndex: i, endIndex: i, changePct: null, amplitudePct: null }; }
      const continued = previous?.direction === direction;
      const startIndex = continued ? previous.startIndex : i;
      const high = continued ? Math.max(previous.high, bar.h) : bar.h;
      const low = continued ? Math.min(previous.low, bar.l) : bar.l;
      previous = { direction, startIndex, endIndex: i, high, low,
        count: continued ? previous.count + 1 : 1,
        days: continued ? previous.days + Number(bar.date !== bars[i - 1].date) : 1,
        changePct: (bar.c / bars[startIndex].o - 1) * 100,
        amplitudePct: (high - low) / bars[startIndex].o * 100 };
      return previous;
    });
  }
  function regressionColorReferences(bars, rawPeriod, rawBasis) {
    const regressionPeriod = normalizeColorRegressionPeriod(rawPeriod), regressionBasis = normalizeColorRegressionBasis(rawBasis);
    const values = regression(bars.map(bar => finite(bar.c) && bar.c > 0 ? bar.c : null), regressionPeriod);
    const source = regressionBasis === "price" ? "close" : regressionBasis;
    return bars.map((bar, i) => {
      const current = regressionBasis === "slope" ? values[i] : bar[parameters.priceFields[source]];
      const baseline = regressionBasis === "slope" ? values[i - 1] : values[i];
      const valid = [bar.o, bar.h, bar.l, bar.c].every(value => finite(value) && value > 0)
        && bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c)
        && finite(current) && current > 0 && finite(baseline) && baseline > 0;
      const equal = valid && Math.abs(current - baseline) <= 1e-12 * Math.max(1, Math.abs(current), Math.abs(baseline));
      return { value: valid ? baseline : null, comparisonValue: valid ? equal ? baseline : current : null,
        comparisonLabel: regressionBasis === "slope" ? "本根回归值" : parameters.priceNames[source],
        kind: "regression", label: "回归线", regressionValue: values[i], regressionPrevious: values[i - 1] ?? null,
        regressionPeriod, regressionBasis };
    });
  }
  function findPriceGaps(bars, times = dayTimes) {
    const gaps = [];
    for (let i = 1; i < bars.length; i++) {
      const previous = bars[i - 1], current = bars[i];
      if (![previous, current].every(bar => bar && [bar.h, bar.l].every(value => finite(value) && value > 0) && bar.h >= bar.l)) continue;
      const previousSlot = times.indexOf(previous.time), currentSlot = times.indexOf(current.time);
      const adjacent = previous.date === current.date
        ? previousSlot >= 0 && currentSlot === previousSlot + 1
        : previous.time === times.at(-1) && current.time === times[0];
      if (!adjacent) continue;
      const up = current.l > previous.h, down = current.h < previous.l;
      if (!up && !down) continue;
      const lower = up ? previous.h : current.h, upper = up ? current.l : previous.l;
      gaps.push({ i, date: current.date, time: current.time, direction: up ? "up" : "down",
        lower, upper, width: upper - lower, pct: (upper - lower) / (up ? previous.h : previous.l) * 100 });
    }
    return gaps;
  }
  function gapContextReferences(bars, gaps, { span = 10, startIndex = 0, endIndex = bars.length - 1 } = {}) {
    normalizeGapColorSpan(span);
    const references = bars.map(() => ({ kind: "gapContext", label: "跳空缺口", value: null,
      gap: null, side: null, distance: null, color: gapContextColors.inactive }));
    const start = Math.max(0, startIndex), end = Math.min(endIndex, bars.length - 1);
    // Only the supplied window/list participates, including filled gaps. Never consult future gaps.
    const ordered = gaps.filter(gap => gap.i >= start && gap.i <= end).slice().sort((a, b) => a.i - b.i);
    let next = 0;
    for (let i = start; i <= end; i++) {
      while (next < ordered.length && ordered[next].i <= i) next++;
      const after = ordered[next - 1], before = ordered[next];
      const afterDistance = after ? i - after.i + 1 : Infinity, beforeDistance = before ? before.i - i : Infinity;
      const side = afterDistance <= beforeDistance ? "after" : "before";
      const distance = Math.min(afterDistance, beforeDistance), gap = side === "after" ? after : before;
      if (distance > span) continue;
      references[i] = { ...references[i], gap, side, distance,
        color: side === "before" ? gapContextColors.before : gapContextColors[gap.direction] };
    }
    return references;
  }
  function colorReferences(bars, mode, firstTime = "10:00", dailyBars = null, period = "30", openingTrends = [], records = recordDefaults(), times = dayTimes, colorMaPeriod = 20, extremaColorComparison = "sameField", priceVolumeColorPrice = "highLow", colorRegressionPeriod = 20, colorRegressionBasis = "price", priceSettings = {}, context = {}) {
    if (!Object.hasOwn(colorNames, mode)) throw new Error("K线配色模式无效。");
    if (Object.hasOwn(priceLevelColorModes, mode)) return priceLevelColorReferences(bars, mode, priceSettings.priceLevels, { ...context, times, period });
    if (mode === "volumePattern") return volumePatternReferences(bars, priceSettings?.volumePatternColor, times, period);
    if (mode === "amplitudeVsChange") return amplitudeChangeReferences(bars, priceSettings.amplitudeChangeColor, { ...context, times, period });
    // Window-specific gap references are supplied by the chart after its gap list is selected.
    if (mode === "gapContext") return gapContextReferences(bars, []);
    if (mode === "aboveMa") return aboveMaColorReferences(bars, colorMaPeriod);
    if (mode === "regression") return regressionColorReferences(bars, colorRegressionPeriod, colorRegressionBasis);
    if (mode === "bodyChangeVsChange") return bodyChangeColorReferences(bars, colorBodyChangePeriod(priceSettings, period), period, times);
    if (Object.hasOwn(extremaColorModes, mode)) return extremaColorReferences(bars, mode, records,
      ["day", "week", "month", "cycle"].includes(period) ? ["15:00"] : times, period, extremaColorComparison, priceVolumeColorPrice);
    if (Object.hasOwn(stageColorModes, mode)) return stageColorReferences(bars, mode, records,
      ["day", "week", "month", "cycle"].includes(period) ? ["15:00"] : times, period);
    const longPeriod = ["week", "month", "cycle"].includes(period), labels = colorLabelsForPeriod(period);
    const firstBars = new Map(bars.filter(bar => bar.time === firstTime).map(bar => [bar.date, bar]));
    const openingComparison = ["openVsPreviousOpen", "openVsPreviousClose"].includes(mode);
    const openingTrend = mode === "openingTrend" || Object.hasOwn(openingTrendModes, mode);
    const selectedTrends = new Set(normalizeOpeningTrends(Object.hasOwn(openingTrendModes, mode) ? [openingTrendModes[mode]] : openingTrends));
    const openingBars = (mode === "todayOpen" || openingComparison || openingTrend) && dailyBars ? new Map(dailyBars.map(bar => [bar.date, bar])) : firstBars;
    const references = bars.map((bar, index) => {
      if (openingTrend) {
        const prior = !longPeriod ? bar.previousClose : period === "cycle" || index === 0 ? bar.previousPeriodClose : bars[index - 1].c;
        const opening = longPeriod ? bar.o : openingBars.get(bar.date)?.o;
        const value = finite(prior) && prior > 0 ? prior : null, openingValue = finite(opening) && opening > 0 ? opening : null;
        const validClose = finite(bar.c) && bar.c > 0;
        const trend = classifyOpeningTrend(openingValue, value, bar.c);
        return { value, label: labels.previousClose, kind: mode, openingValue, openingLabel: labels.todayOpen.replace(/价$/, ""),
          trend, highlighted: selectedTrends.has(trend),
          openingChange: value !== null && openingValue !== null ? (openingValue / value - 1) * 100 : null,
          walkChange: validClose && openingValue !== null ? (bar.c / openingValue - 1) * 100 : null };
      }
      if (openingComparison) {
        const previousKind = mode === "openVsPreviousClose" ? "previousClose" : "previousOpen";
        const value = !longPeriod ? bar[previousKind] : previousKind === "previousOpen" ? bars[index - 1]?.o
          : period === "cycle" || index === 0 ? bar.previousPeriodClose : bars[index - 1].c;
        const opening = longPeriod ? bar.o : openingBars.get(bar.date)?.o;
        return { value: finite(value) && value > 0 ? value : null, label: labels[previousKind].replace(/价$/, ""), kind: mode,
          comparisonValue: finite(opening) && opening > 0 ? opening : null, comparisonLabel: labels.todayOpen.replace(/价$/, "") };
      }
      if (longPeriod) {
        const kind = mode.startsWith("first") ? "previousClose" : mode;
        const previous = bars[index - 1];
        const value = kind === "todayOpen" ? bar.o : kind === "previousClose" ? (period === "cycle" ? bar.previousPeriodClose : index ? previous.c : bar.previousPeriodClose)
          : previous?.[{ previousLow: "l", previousHigh: "h", previousOpen: "o" }[kind]];
        return { value: finite(value) && value > 0 ? value : null, label: labels[kind].replace(/价$/, ""), kind };
      }
      if (mode === "todayOpen") {
        const value = openingBars.get(bar.date)?.o;
        return { value: finite(value) && value > 0 ? value : null, label: "今日开盘", kind: mode };
      }
      if (mode.startsWith("previous")) {
        const value = bar[mode];
        return { value: finite(value) && value > 0 ? value : null,
          label: { previousClose: "昨收", previousLow: "昨日最低", previousHigh: "昨日最高", previousOpen: "昨日开盘" }[mode], kind: mode };
      }
      const useClose = bar.time === firstTime;
      const first = firstBars.get(bar.date);
      const value = useClose ? bar.previousClose : first?.[mode === "firstHigh" ? "h" : "l"];
      return { value: finite(value) && value > 0 ? value : null,
        label: useClose ? "昨收" : mode === "firstHigh" ? "首根最高" : "首根最低", kind: useClose ? "previousClose" : mode };
    });
    if (priceSettings.colorStyle === "whole" && !openingTrend && !openingComparison) {
      const values = parameters.priceValues(bars, priceSettings, "color"), label = parameters.priceSummary(priceSettings, "color");
      return references.map((reference, i) => ({ ...reference, comparisonValue: values[i], comparisonLabel: label }));
    }
    return references;
  }
  function previousPrice(bar, settings, kind) {
    const source = parameters.resolvePriceSource(settings, kind);
    const field = { close: "previousClose", open: "previousOpen", high: "previousHigh", low: "previousLow" }[source];
    return finite(bar[field]) ? bar[field] : null;
  }
  function calculate(bars, rawSettings, { times = dayTimes, recordBars = null, chipRows = [], period = "30", includeSub = true, calendar = [], priceLevelCalculator = null } = {}) {
    const settings = normalizeSettings(rawSettings), overlays = [];
    const p = parameters.resolveParameters(settings, period), unique = values => [...new Set(values)];
    const chips = settings.overlays.includes("chipCost") ? chipRecords(bars, chipRows, period) : [];
    const series = (key, label, values, color) => ({ key, label, values, color });
    for (const kind of settings.overlays) {
      const input = parameters.priceRoles[kind] ? parameters.priceBars(bars, settings, kind) : bars;
      const closes = input.map(bar => bar.c), before = overlays.length;
      if (kind === "vwma") unique(p.vwma.periods).forEach((period, i) => overlays.push(series("vwma" + period, "VWMA" + period, vwma(input, period), colors[i])));
      if (kind === "chipCost") for (const [i, key] of settings.chipLines.entries()) overlays.push({
        ...series("chipCost" + key, (settings.chipSource === "local" ? "筹码估算" : "筹码") + chipLines[key], chips.map(row => finite(row?.[key]) ? row[key] : null),
          colors[i]),
        step: true, dash: ["cost5", "cost95"].includes(key) ? "5,4" : null });
      if (["sma", "ema", "wma", "hma", "dema", "tema"].includes(kind)) unique(p.ma.periods).forEach((period, i) => overlays.push(series(kind + period,
        (kind === "sma" ? "MA" : kind.toUpperCase()) + period, { sma, ema, wma, hma, dema, tema }[kind](closes, period), colors[i])));
      if (kind === "gmma") {
        unique(p.gmma.short).forEach((period, i) => overlays.push(series("gmmaShort" + period, "顾比短" + period, ema(closes, period), colors[i])));
        unique(p.gmma.long).forEach((period, i) => overlays.push({ ...series("gmmaLong" + period, "顾比长" + period, ema(closes, period), colors[i]), dash: "5,3" }));
      }
      if (kind === "regression") {
        parameters.regressionLines(settings, p).forEach((row, i) => overlays.push(series(row.index ? "regression2" : "regression", "回归" + row.period + " · " + parameters.priceNames[row.source], regression(parameters.priceValues(bars, settings, "regression", row.role), row.period), colors[i])));
      }
      if (kind === "bbi") overlays.push(series("bbi", "BBI(" + p.bbi.periods.join("/") + ")", bbi(closes, p.bbi.periods), colors[0]));
      if (kind === "donchian") {
        const channel = donchian(input, p.donchian.period);
        for (const [key, label, color] of [["middle", "DC中", colors[0]], ["upper", "DC上", colors[1]], ["lower", "DC下", colors[2]]]) overlays.push(series("donchian" + key, label + p.donchian.period, channel[key], color));
      }
      if (kind === "boll") {
        const bands = boll(closes, p.boll.period);
        for (const [key, label, color] of [["middle", "BOLL中", colors[0]], ["upper", "BOLL上", colors[1]], ["lower", "BOLL下", colors[2]]]) overlays.push(series("boll" + key, label + p.boll.period, bands[key], color));
      }
      for (const line of overlays.slice(before)) {
        line.priceSource = parameters.priceSummary(settings, kind);
        if (kind !== "regression" && line.priceSource) line.label += " · " + line.priceSource;
        line.warnings = parameters.priceRoles[kind] ? parameters.priceWarnings(bars, settings, kind) : [];
      }
    }
    const sub = includeSub ? calculateSub(bars, settings, { times, period }) : null;
    const recordTimes = ["day", "week", "month"].includes(period) ? ["15:00"] : times;
    return { overlays, sub, parameters: p, chipDates: chips.map(row => row?.date || null), references: colorReferences(bars, settings.colorMode, times[0],
      period === "day" ? bars : null, period, settings.openingTrends, settings.records, times, settings.colorMaPeriod, settings.extremaColorComparison, settings.priceVolumeColorPrice, settings.colorRegressionPeriod, settings.colorRegressionBasis, settings, { calendar, priceLevelCalculator }),
      priceRecords: priceRecords(bars, settings.records, recordTimes, settings),
      records: !recordBars && ["week", "month", "cycle"].includes(period) ? new Map()
        : dailyVolumeRecords(recordBars || bars, settings.records, recordBars ? ["15:00"] : recordTimes) };
  }
  const bodyChangeComparison = {
    colors: { greater: "#F16B73", less: "#60A5FA" }, opacity: .18,
    labels: { greater: "实体涨幅较大 · 淡红背景18%", less: "实体涨幅较小 · 淡蓝背景18%", equal: "两者相等 · 无背景", missing: "比较值缺失 · 无背景" },
    rule: "同周期、同N区间、同复权，比较带符号未舍入原值；实体涨幅较大淡红、较小淡蓝（18%），相等或任一值缺失无背景。"
  };
  function compareBodyChange(bodyChangePct, changePct) {
    if (!finite(bodyChangePct) || !finite(changePct)) return "missing";
    const tolerance = 1e-10 * Math.max(1, Math.abs(bodyChangePct), Math.abs(changePct));
    const difference = bodyChangePct - changePct;
    return Math.abs(difference) <= tolerance ? "equal" : difference > 0 ? "greater" : "less";
  }
  function changeBaselines(bars, period, times) {
    return bars.map((bar, i) => {
      if (["week", "month", "cycle"].includes(period)) return bar.previousPeriodClose;
      if (period === "day" || bar.time === times[0]) return bar.previousClose;
      return i && bars[i - 1].date === bar.date ? bars[i - 1].c : null;
    });
  }
  function intervalChanges(bars, baselines, lookback, period) {
    return bars.map((bar, i) => {
      const baseline = baselines[i - lookback + 1];
      if ((period === "cycle" && bar.cycle && bar.cycle.actualEnd !== undefined && bar.cycle.actualEnd !== bar.cycle.end)
        || !finite(baseline) || baseline <= 0 || !finite(bar.c) || bar.c <= 0) return null;
      const value = (bar.c - baseline) / baseline * 100;
      return finite(value) ? value : null;
    });
  }
  function bodyChanges(bars, lookback) {
    checkPeriod(lookback);
    return bars.map((bar, i) => {
      const first = bars[i - lookback + 1];
      const complete = (row, endpoint) => !row.cycle || !row.cycle.missingCount
        && (row.cycle[endpoint === "start" ? "actualStart" : "actualEnd"] === undefined
          || row.cycle[endpoint === "start" ? "actualStart" : "actualEnd"] === row.cycle[endpoint]);
      if (!first || !finite(first.o) || first.o <= 0 || !finite(bar.c) || bar.c <= 0
        || !complete(first, "start") || !complete(bar, "end")) return null;
      const value = (bar.c / first.o - 1) * 100;
      return finite(value) ? value : null;
    });
  }
  function bodyChangeColorReferences(bars, lookback = 1, period = "30", times = dayTimes) {
    const body = bodyChanges(bars, lookback);
    const change = intervalChanges(bars, changeBaselines(bars, period, times), lookback, period);
    return bars.map((bar, i) => {
      const comparison = compareBodyChange(body[i], change[i]);
      const first = bars[i - lookback + 1];
      return { kind: "bodyChangeVsChange", value: null, label: "实体涨跌幅", lookback,
        startDate: first?.date ?? null,
        start: first ? first.cycle?.labelStart || first.cycle?.start || first.periodStart || first.date + " " + first.time : null,
        end: bar.cycle?.end || bar.date + " " + bar.time,
        bodyChangePct: body[i], changePct: change[i], comparison,
        difference: comparison === "missing" ? null : body[i] - change[i] };
    });
  }
  function calculateSub(bars, pane, { times = dayTimes, period = "30", priceSources = pane.priceSources } = {}) {
    const settings = { ...normalizeSubPane({ ...pane, visible: pane.visible ?? true }), priceSources: parameters.normalizePriceSources(priceSources) };
    const sourceBars = bars, kind = settings.subIndicator;
    const warnings = parameters.priceRoles[kind] ? parameters.priceWarnings(bars, settings, kind) : [];
    if (parameters.priceRoles[kind]) bars = parameters.priceBars(bars, settings, kind);
    const p = parameters.resolveParameters(settings, period), closes = bars.map(bar => bar.c), unique = values => [...new Set(values)];
    const series = (key, label, values, color) => ({ key, label, values, color });
    const sub = { id: settings.subIndicator, name: parameters.name(settings.subIndicator, subNames, p), unit: subUnits[settings.subIndicator], lines: [], histogram: null, histograms: [], dailyHistogram: null, references: [], bounds: null };
    if (sub.id === "volume") {
      const volumes = bars.map(bar => finite(bar.v) && bar.v >= 0 ? bar.v : null);
      sub.lines = unique(p.volume.periods).map((period, i) => series("volumeMa" + period, "均量" + period, sma(volumes, period), colors[i]));
    } else if (sub.id === "amount") {
      const amounts = bars.map(bar => finite(bar.amount) && bar.amount >= 0 ? bar.amount : null);
      sub.lines = unique(p.amount.periods).map((period, i) => series("amountMa" + period, "均额" + period, sma(amounts, period), colors[i]));
    } else if (sub.id === "macd") {
      const values = macd(closes, p.macd.fast, p.macd.slow, p.macd.signal); sub.histogram = values.histogram; sub.references = [0];
      sub.lines = [series("dif", "DIF", values.dif, colors[0]), series("dea", "DEA", values.dea, colors[1])];
    } else if (sub.id === "kdj") {
      const values = kdj(bars, p.kdj.period, p.kdj.k, p.kdj.d); sub.references = [20, 50, 80];
      sub.lines = [series("k", "K", values.k, colors[0]), series("d", "D", values.d, colors[1]), series("j", "J", values.j, colors[2])];
    } else if (sub.id === "rsi") {
      sub.lines = unique(p.rsi.periods).map((period, i) => series("rsi" + period, "RSI" + period, rsi(closes, period), colors[i])); sub.references = [30, 50, 70]; sub.bounds = [0, 100];
    } else if (sub.id === "cci") {
      sub.lines = [series("cci", "CCI" + p.cci.period, cci(bars, p.cci.period), colors[0])]; sub.references = [-100, 0, 100];
    } else if (sub.id === "wr") {
      sub.lines = unique(p.wr.periods).map((period, i) => series("wr" + period, "W&R" + period, williams(bars, period), colors[i])); sub.references = [-80, -50, -20]; sub.bounds = [-100, 0];
    } else if (sub.id === "obv") {
      const values = obv(bars);
      sub.lines = [series("obv", "OBV", values, colors[0]), series("obvMa", "MA" + p.obv.signal, sma(values, p.obv.signal), colors[1])]; sub.references = [0];
    } else if (sub.id === "atr") {
      sub.lines = [series("atr", "ATR" + p.atr.period, atr(bars, p.atr.period), colors[0])];
    } else if (sub.id === "bias") {
      sub.lines = unique(p.bias.periods).map((period, i) => series("bias" + period, "BIAS" + period, bias(closes, period), colors[i])); sub.references = [0];
    } else if (sub.id === "bodyChange") {
      sub.lookback = bodyChangePeriod(settings, period);
      sub.name += `（N=${sub.lookback} · ${sub.lookback}${periodUnit(period)}）`;
      sub.histogram = bodyChanges(sourceBars, sub.lookback);
      sub.comparisonChangePct = intervalChanges(sourceBars, changeBaselines(sourceBars, period, times), sub.lookback, period);
      sub.references = [0];
    } else if (sub.id === "changeAmplitude") {
      const lookback = changeAmplitudePeriod(settings, period), unit = periodUnit(period);
      sub.lookback = lookback;
      sub.name += `（${lookback}${unit}）`;
      const baselines = changeBaselines(bars, period, times);
      const change = intervalChanges(bars, baselines, lookback, period);
      const validRange = bar => (period !== "cycle" || !bar.cycle?.missingCount)
        && finite(bar.h) && finite(bar.l) && bar.h >= bar.l && bar.l > 0;
      const highs = rollingExtreme(bars.map(bar => validRange(bar) ? bar.h : null), lookback, true);
      const lows = rollingExtreme(bars.map(bar => validRange(bar) ? bar.l : null), lookback, false);
      const amplitude = bars.map((bar, i) => {
        const baseline = baselines[i - lookback + 1];
        return finite(baseline) && baseline > 0 && finite(highs[i]) && finite(lows[i])
          ? (highs[i] - lows[i]) / baseline * 100 : null;
      });
      sub.rawValues = { change, amplitude };
      sub.histogram = change.map(value => passesAbsolute(value, settings.changeAmplitudeFilter.change, settings.changeAmplitudeCompare.change) ? value : null);
      sub.lines = [series("amplitude", "振幅", amplitude.map(value => passesAbsolute(value, settings.changeAmplitudeFilter.amplitude, settings.changeAmplitudeCompare.amplitude) ? value : null), colors[1])];
      sub.references = [0];
    } else if (sub.id === "industryChange" || sub.id === "industryAmplitude") {
      sub.references = [0]; sub.bounds = sub.id === "industryChange" ? [-100, 100] : [0, 100];
    } else if (sub.id === "listBaseline" || sub.id === "listMacd") {
      sub.unit = "只"; sub.references = [0];
    } else if (["listChange", "listAmplitude", "listThreshold", "industryPriceChange"].includes(sub.id)) {
      sub.references = [0]; sub.bounds = sub.id === "listAmplitude" ? [0, 100] : [-100, 100];
    } else if (sub.id === "rangeReturn") {
      const unit = { day: "日", week: "周", month: "月", cycle: "段" }[period] || "根";
      sub.histograms = unique(p.rangeReturn.periods).map((lookback, i) => ({
        ...series("rangeReturn" + lookback, lookback + unit + "涨幅", roc(closes, lookback), colors[i]), period: lookback }));
      sub.dailyHistogram = { ...series("dailyReturn", ["week", "month", "cycle"].includes(period) ? "期末日涨跌" : "当日涨跌",
        bars.map((bar, i) => { const prior = previousPrice(sourceBars[i], settings, "rangeReturn");
          return finite(bar.c) && bar.c > 0 && finite(prior) && prior > 0 ? (bar.c / prior - 1) * 100 : null; }), "#ff4d4f") };
      sub.references = [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50];
    } else if (sub.id === "dmi") {
      const values = dmi(bars, p.dmi.period);
      sub.lines = [["pdi", "+DI", colors[0]], ["mdi", "−DI", colors[1]], ["adx", "ADX", colors[2]], ["adxr", "ADXR", colors[3]]]
        .map(([key, label, color]) => series(key, label, values[key], color));
      sub.references = [20, 25]; sub.bounds = [0, 100];
    } else if (["roc", "mtm", "psy"].includes(sub.id)) {
      const config = p[sub.id], values = { roc, mtm, psy }[sub.id](closes, config.period);
      sub.lines = [series(sub.id, sub.id.toUpperCase() + config.period, values, colors[0]), series(sub.id + "Ma", "MA" + config.signal, sma(values, config.signal), colors[1])];
      sub.references = sub.id === "psy" ? [25, 50, 75] : [0];
      if (sub.id === "psy") sub.bounds = [0, 100];
    } else if (sub.id === "trix") {
      const values = trix(closes, p.trix.period, p.trix.signal);
      sub.lines = [series("trix", "TRIX" + p.trix.period, values.trix, colors[0]), series("trixSignal", "EMA" + p.trix.signal, values.signal, colors[1])]; sub.references = [0];
    } else if (sub.id === "mfi") {
      sub.lines = [series("mfi", "MFI" + p.mfi.period, mfi(bars, p.mfi.period), colors[0])]; sub.references = [20, 50, 80]; sub.bounds = [0, 100];
    } else if (sub.id === "cmf") {
      sub.lines = [series("cmf", "CMF" + p.cmf.period, cmf(bars, p.cmf.period), colors[0])]; sub.references = [-.05, 0, .05];
    }
    sub.priceSource = parameters.priceSummary(settings, sub.id === "listMacd" ? "macd" : sub.id);
    if (parameters.priceRoles[sub.id]) sub.priceLabel = parameters.priceNames[parameters.resolvePriceSource(settings, sub.id)].replace(/价$/, "");
    sub.warnings = warnings;
    if (sub.priceSource) sub.name += " · " + sub.priceSource;
    sub.states = subStates(sub, bars, times);
    return sub;
  }
  const api = { overlayNames, subNames, overlayDescriptions, subDescriptions, colorNames, colorModes, stageColorModes, extremaColorModes, extremaRecords, gapContextColors, normalizeGapColorSpan, findPriceGaps, gapContextReferences, candleStyleNames, candleStyleDescriptions, gapLimits, openingTrendNames, openingTrendModes, openingTrendOrder, classifyOpeningTrend, recordTypes, recordRangeMax, recordOpacities, recordOpacity, recordHeightRatio, recordUnit, priceRecords, chipLines, eventTypes, markerKinds, markerStyleNames, markerStyleOptions, markerStyleFor, sharedMarkerStyle, eventShape, signedMarkerSpan, referenceEventShape, defaults, normalizeSettings, dailyRecords, dailyVolumeRecords,
    priceLevelTypes, priceLevelDefaults, normalizePriceLevels, createPriceLevelCalculator, priceLevelColorModes, priceLevelColorReferences,
    subPaneOrder, defaultSubPanes, normalizeSubPane, activateSubPane, updateSubPane, calculateSub, normalizeChangeAmplitudePeriods, changeAmplitudePeriod, periodUnit, listPriceStatsDefaults, normalizeListPriceStats, listThresholdStatsDefaults, normalizeListThresholdStats, colorMaPeriodMax, normalizeColorRegressionPeriod, normalizeColorRegressionBasis, regressionColorBasisNames, regressionColorReferences,
    calculateMain: (bars, settings, options) => calculate(bars, settings, { ...options, includeSub: false }),
    rollingExtreme, previousPrice, sma, ema, wma, vwma, chipRecords, hma, dema, tema, bbi, donchian, dmi, roc, mtm, trix, mfi, cmf, psy, regression, boll, macd, kdj, rsi, cci, williams, obv, atr, supertrend, chandelier, bias, subStates, colorLabelsForPeriod, colorNamesForPeriod, colorReferences, commonReferenceIndices, commonIndexMarker, layoutReferenceLabels, breadthThresholds, resolveIndustry, rankReferenceMarkers, summarizeChangeAmplitude, filterChangeAmplitudeTop, filterRangeReturnTop, annotateTopSignals, calculate };
  Object.assign(api, { amplitudeChangeDefaults, normalizeAmplitudeChangeColor, amplitudeChangePeriod, amplitudeChangeReferences, volumePatterns, volumePatternDefaults, normalizeVolumePatternColor, volumePatternReferences, normalizeBodyChangePeriods, bodyChangePeriod, bodyChanges, compareBodyChange, bodyChangeComparison, normalizeColorBodyChangePeriods, colorBodyChangePeriod, bodyChangeColorReferences, normalizeChangeAmplitudeCompare, normalizeChangeAmplitudeRanking, passesAbsolute, amplitudeAnomaly, regressionRunStats });
  globalThis.KlineIndicators = api;
  if (typeof module !== "undefined") module.exports = api;
})();
