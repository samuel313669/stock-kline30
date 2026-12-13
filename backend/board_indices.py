"""Read-only TDX market/board indices and exact daily threshold segmentation."""
from collections import OrderedDict
import datetime as dt
import hashlib
from fractions import Fraction
import math
from pathlib import Path
import re
import struct
import threading
import time

from market_data import DataError, now, read_tnf
from period_metrics import period_metrics, INDEX_FIELDS
from search_utils import pinyin_search_keys, pinyin_search_sources

CATEGORIES = {"12": "行业", "2": "行业（旧版）", "3": "地域", "4": "概念", "5": "风格"}
TDX_MARKET_INDICES = ("880008", "880009", "880018", "880019", "880038", "880039", "880048", "880049", "880078", "880079")
INDEX_PATTERNS = {"sh": r"(?:000[0-9]{3}|" + "|".join(TDX_MARKET_INDICES) + ")", "sz": r"399[0-9]{3}", "bj": r"899[0-9]{3}"}
INDEX_CATEGORIES = {"sh": "沪市指数", "sz": "深市指数", "bj": "北证指数"}
MARKET_INDEX_CATEGORIES = ("主要指数", *INDEX_CATEGORIES.values())
CHART_INDEX_CATEGORIES = ("行业", "行业（旧版）", "概念", "自定义", *MARKET_INDEX_CATEGORIES)
# Ranking only: names and availability always come from the local TDX directory.
MAIN_INDICES = ("sh:000001", "sz:399001", "sz:399006", "sh:000688", "sh:000680",
                "sh:000698", "sh:000699", "sh:000300", "sh:000016", "sh:000010",
                "sh:000905", "sh:000852", "sh:000510", "sh:000903", "sz:399330",
                "sz:399106", "sz:399102", "sz:399673", "bj:899050",
                *("sh:" + code for code in TDX_MARKET_INDICES))
INDEX_ALIASES = {"sh:000001": ["上证综指", "上证综合指数"],
                 "sz:399001": ["深证成份指数"], "sz:399006": ["创业板指数"],
                 "sh:000680": ["科创板指", "科创板指数", "科创板综合指数"],
                 "sh:000688": ["科创板指", "科创板指数", "上证科创板50成份指数"]}
for _code, _scope in zip(TDX_MARKET_INDICES[::2], ("全A", "主板", "创业板", "科创板", "北证")):
    INDEX_ALIASES["sh:" + _code] = [_scope + "等权指数"]
    INDEX_ALIASES["sh:" + str(int(_code) + 1)] = [_scope + "中位数", _scope + "中位数指数"]


def index_instrument_type(category):
    if category == "概念":
        return "concept-index"
    if category == "自定义":
        return "custom-index"
    return "market-index" if category in MARKET_INDEX_CATEGORIES else "industry-index"


def parse_daily(blob, cutoff, since=None, *, skip_invalid=False):
    """Validate the requested history plus its immediate preceding daily record.

    Decades-old index records can have inconsistent OHLC. They do not affect
    the requested signals; an invalid record within the needed window still fails.
    """
    if len(blob) % 32:
        raise DataError("指数日线文件正在写入或不完整，请更新通达信日线后重试。")
    def checked(day, o, high, low, close, volume, amount):
        if min(o, high, low, close) <= 0 or low > min(o, close) or high < max(o, close):
            if skip_invalid:
                return None
            raise DataError("指数日线含无效价格，请重新下载该指数日线。")
        return {"date": day.isoformat(), "open": o, "high": high, "low": low, "close": close, "volume": volume,
                "amount": amount if math.isfinite(amount) and amount >= 0 else None}

    rows, previous = {}, None
    for packed, o, high, low, close, amount, volume, reserved in struct.iter_unpack("<IIIIIfII", blob):
        try:
            day = dt.date(packed // 10000, packed // 100 % 100, packed % 100)
        except ValueError:
            raise DataError("指数日线文件含无效日期。") from None
        if day > cutoff:
            continue
        if since is not None and day < since:
            if previous is None or day >= previous[0]:
                previous = (day, o, high, low, close, volume, amount)
            continue
        # Keep prices in their integer storage units; ratios need no scaling.
        value = checked(day, o, high, low, close, volume, amount)
        if value is not None:
            rows[day.isoformat()] = value
        elif skip_invalid:
            rows.pop(day.isoformat(), None)
    if previous is not None:
        value = checked(*previous)
        if value is not None:
            rows[previous[0].isoformat()] = value
    return [rows[day] for day in sorted(rows)]


def thresholds_from(payload, allow_disabled=False):
    values = payload.get("thresholds", {"up": 3, "down": 3, "amplitude": 5})
    if not isinstance(values, dict) or set(values) - {"up", "down", "amplitude"}:
        raise DataError("阈值须包含上涨、下跌或振幅数值。")
    thresholds = {}
    for key in ("up", "down", "amplitude"):
        value = values.get(key)
        if value is None:
            thresholds[key] = None
            continue
        try:
            valid = type(value) in (int, float) and math.isfinite(value) and value >= 0
        except OverflowError:
            valid = False
        if not valid:
            raise DataError("阈值必须是非负有限百分比；不启用的条件请设为 null。")
        thresholds[key] = Fraction(str(value))
    if not allow_disabled and all(value is None for value in thresholds.values()):
        raise DataError("至少启用一个分割条件。")
    return thresholds


def daily_signals(rows, calendar, start, end):
    """Inclusive partitions of the common calendar, with trigger day in old segment.

    Missing board days and the immediately following day cannot supply a daily
    close-to-close signal. Report these instead of treating a multi-day move as
    a one-day return. Calendar is the full market calendar, not the scope list.
    """
    if not rows:
        raise DataError("该指数没有已收盘的有效日线，请下载日线后重试。")
    days = [day for day in calendar if max(start, rows[0]["date"]) <= day <= min(end, rows[-1]["date"])]
    if not days:
        raise DataError("所选范围内指数日线与30分钟行情没有重叠的交易日。")
    by_date = {row["date"]: row for row in rows}
    previous = {row["date"]: rows[i - 1] if i else None for i, row in enumerate(rows)}
    indices = {day: i for i, day in enumerate(calendar)}
    issues, signals = [], {}
    for day in days:
        row = by_date.get(day)
        prev = previous.get(day)
        market_index = indices[day]
        expected = calendar[market_index - 1] if market_index else None
        reason = None
        if not row:
            reason = "缺少指数日线，无法判断阈值"
        elif not prev or (expected and prev["date"] < expected):
            reason = "缺少上一交易日收盘，无法判断阈值"
        if reason:
            issues.append({"date": day, "reason": reason})
            continue
        change = Fraction((row["close"] - prev["close"]) * 100, prev["close"])
        amplitude = Fraction((row["high"] - row["low"]) * 100, prev["close"])
        signals[day] = {"up": change, "down": -change, "amplitude": amplitude}
    return days, signals, issues


def split_dates(rows, calendar, start, end, thresholds):
    days, signals, issues = daily_signals(rows, calendar, start, end)
    segments, begin = [], 0
    for i, day in enumerate(days):
        measures = signals.get(day)
        if measures is None:
            continue
        triggers = [key for key, threshold in thresholds.items() if threshold is not None and measures[key] > threshold]
        if triggers:
            segments.append({"start": days[begin], "end": day, "tradingDays": i - begin + 1,
                             "triggerDate": day, "reasons": triggers,
                             "change": float(measures["up"]), "amplitude": float(measures["amplitude"])})
            begin = i + 1
    if begin < len(days):
        segments.append({"start": days[begin], "end": days[-1], "tradingDays": len(days) - begin,
                         "triggerDate": None, "reasons": [], "change": None, "amplitude": None})
    for i, segment in enumerate(segments):
        segment.update(id=segment["start"] + ":" + segment["end"], number=i + 1,
                       uncertainDays=sum(segment["start"] <= issue["date"] <= segment["end"] for issue in issues))
    return {"start": days[0], "end": days[-1], "tradingDays": len(days), "segments": segments, "issues": issues}


class BoardIndices:
    def __init__(self, home, clock=now, *, industry=None, provider=None, bank_resonance=None):
        self.home = Path(home)
        self.clock = clock
        self.lock = threading.Lock()
        self.cache = OrderedDict()
        self.catalog_lock = threading.Lock()
        self.catalog_cache = None
        self.catalog_signature = None
        self.catalog_at = 0.
        self.industry = industry
        self.provider = provider
        self.bank_resonance = bank_resonance

    def synthetic_reader(self):
        if self.industry is None:
            from indicator_stats import IndicatorStats
            from market_data import MarketData
            self.industry = IndicatorStats(self.provider or MarketData(home=self.home), clock=self.clock).industry_indices
        return self.industry

    def read_synthetic(self, key, baseline=None, *, refresh=False, end=None):
        from bank_resonance import is_custom_key
        if is_custom_key(key):
            if not self.bank_resonance:
                raise DataError("银行共振自定义指数服务未初始化。")
            return self.bank_resonance.read(key, end=end)
        return self.synthetic_reader().read(key, baseline, refresh=refresh, end=end)

    def chart_synthetic(self, key, baseline=None, *, period="day", history_days=None, refresh=False, daily=False, all_history=False):
        from bank_resonance import is_custom_key
        if is_custom_key(key):
            if not self.bank_resonance:
                raise DataError("银行共振自定义指数服务未初始化。")
            return self.bank_resonance.chart(key, baseline, period=period, history_days=history_days,
                                             refresh=refresh, daily=daily, all_history=all_history)
        return self.synthetic_reader().chart(key, baseline, period=period, history_days=history_days,
                                             refresh=refresh, daily=daily, all_history=all_history)

    def chart_catalog(self):
        original_error = None
        try:
            result = self.catalog()
        except DataError as exc:
            original_error = exc
            result = {"indices": [], "meta": {"warnings": ["缺少通达信原始指数目录。"]}}
        custom = self.bank_resonance.catalog() if self.bank_resonance else []
        added_custom = False
        try:
            synthetic = self.synthetic_reader().catalog()
            result = {**result, "indices": [*result["indices"], *synthetic, *custom]}
            added_custom = True
            if not result["indices"] and original_error:
                raise original_error
            days, source, _ = self.industry.calendar()
            result = {**result, "meta": {**result["meta"], "industryCalendar": days, "industryCalendarSource": source}}
            baseline, _, _ = self.industry.baseline()
            return {**result,
                    "meta": {**result["meta"], "industryBaselineDate": baseline, "industryCalendar": days, "industryCalendarSource": source}}
        except DataError as exc:
            if custom and not added_custom:
                result = {**result, "indices": [*result["indices"], *custom]}
            if not result["indices"] and original_error:
                raise original_error
            return {**result, "meta": {**result["meta"], "industryIndexError": str(exc)}}

    def catalog(self):
        directory = self.home / "T0002/hq_cache"
        paths = [directory / f"{exchange}{kind}.tnf" for exchange in INDEX_PATTERNS for kind in ("s", "m")]
        paths += [directory / "tdxzs3.cfg", directory / "tdxzs.cfg"]
        signature = (self.clock().year, tuple((str(path), path.stat().st_size, path.stat().st_mtime_ns)
                                             if path.is_file() else (str(path), None, None) for path in paths))
        with self.catalog_lock:
            if signature == self.catalog_signature and self.catalog_cache is not None and time.monotonic() - self.catalog_at < 5:
                return self.catalog_cache
            result = self._load_catalog()
            self.catalog_cache, self.catalog_signature, self.catalog_at = result, signature, time.monotonic()
            return result

    def _load_catalog(self):
        directory = self.home / "T0002/hq_cache"
        found, warnings = {}, []

        def add(exchange, code, name, category):
            identity = exchange + ":" + code
            aliases = list(INDEX_ALIASES.get(identity, []))
            if "科创" in name:
                aliases.append(name.replace("科创", "科创板"))
            found[identity] = {"id": identity, "code": code + "." + exchange.upper(),
                               "exchange": exchange, "name": name, "category": category,
                               "aliases": aliases,
                               "searchPinyin": pinyin_search_sources(name, *aliases, category),
                               "searchKeys": list(dict.fromkeys(key for text in (name, *aliases, category)
                                                                 for key in pinyin_search_keys(text))),
                               "hasDailyData": (self.home / "vipdoc" / exchange / "lday" / f"{exchange}{code}.day").is_file()}
            found[identity]["hasMinuteData"] = (self.home / "vipdoc" / exchange / "fzline" / f"{exchange}{code}.lc5").is_file()

        for exchange, pattern in INDEX_PATTERNS.items():
            paths = [directory / f"{exchange}{kind}.tnf" for kind in ("s", "m")]
            paths = [path for path in paths if path.is_file()]
            if not paths:
                warnings.append(f"缺少{INDEX_CATEGORIES[exchange]}目录，请更新通达信行情。")
                continue
            for path in paths:
                try:
                    rows = read_tnf(path, exchange, pattern=pattern)
                    break
                except (DataError, OSError):
                    warnings.append(f"无法完整读取 {path.name} 指数目录，已尝试其他可用来源。")
            else:
                continue
            for row in rows:
                category = "主要指数" if exchange + ":" + row["key"] in MAIN_INDICES else INDEX_CATEGORIES[exchange]
                add(exchange, row["key"], row["name"], category)

        path = directory / "tdxzs3.cfg"
        if not path.is_file():
            path = directory / "tdxzs.cfg"
        try:
            lines = path.read_bytes().decode("gbk", errors="replace").splitlines()
        except OSError:
            lines = []
            warnings.append("缺少或无法读取板块指数配置，请更新通达信板块数据。")
        for line in lines:
            fields = line.split("|")
            if len(fields) < 3:
                continue
            name, code, kind = (field.strip() for field in fields[:3])
            if name and kind in CATEGORIES and re.fullmatch(r"88[0-9]{4}", code):
                add("sh", code, name, CATEGORIES[kind])
        if not found:
            raise DataError("未读取到通达信指数目录，请更新通达信行情与板块数据。")
        categories = ["主要指数", *INDEX_CATEGORIES.values(), *CATEGORIES.values()]
        return {"indices": sorted(found.values(), key=lambda row: (
                    categories.index(row["category"]),
                    MAIN_INDICES.index(row["id"]) if row["id"] in MAIN_INDICES else len(MAIN_INDICES), row["code"])),
                "meta": {"source": "通达信沪深北指数与板块指数日线", "year": self.clock().year,
                         "warnings": warnings}}

    def index_reader(self, key, *, industry_only=False):
        from market_data import MarketData
        board = next((row for row in self.catalog()["indices"]
                      if "index-" + row["id"].replace(":", "-") == key
                      and row["category"] in (("行业", "行业（旧版）") if industry_only else CHART_INDEX_CATEGORIES)), None)
        if board is None:
            raise KeyError(key)
        stock = {**board, "key": board["code"][:6]}
        reader = MarketData(home=self.home)
        reader.catalog = lambda: {"stocks": [stock]}
        return reader, stock

    def industry_reader(self, key):
        return self.index_reader(key, industry_only=True)

    def industry_chart(self, key, year=None, adjustment="none", refresh=False, period="day", history_days=None, *, daily=False, all_history=False):
        return self.index_chart(key, year, adjustment, refresh, period, history_days, daily=daily, all_history=all_history, industry_only=True)

    def index_chart(self, key, year=None, adjustment="none", refresh=False, period="day", history_days=None, *, daily=False, all_history=False, industry_only=False, baseline_date=None):
        if adjustment != "none":
            raise DataError("指数使用原始指数点位，不适用个股复权。")
        from industry_indices import is_synthetic
        from bank_resonance import is_custom_key
        if is_custom_key(key):
            if not self.bank_resonance:
                raise DataError("银行共振自定义指数服务未初始化。")
            return self.bank_resonance.chart(key, baseline_date, period=period, history_days=history_days,
                                             refresh=refresh, daily=daily, all_history=all_history)
        if is_synthetic(key):
            return self.synthetic_reader().chart(key, baseline_date, period=period, history_days=history_days,
                                                 refresh=refresh, daily=daily, all_history=all_history)
        reader, stock = self.index_reader(key, industry_only=industry_only)
        instrument_type = index_instrument_type(stock["category"])
        label = {"concept-index": "概念指数", "industry-index": "行业指数", "market-index": "大盘指数"}[instrument_type]
        try:
            if daily:
                result = reader.daily_returns(stock["key"], year, "none", refresh, history_days, all_history=all_history)
            else:
                result = reader.stock(stock["key"], year, "none", refresh, period, history_days=history_days)
        except DataError as exc:
            raise DataError(str(exc).replace("个股", label).replace("股票", label)) from None
        result.update(key=key, boardId=stock["id"])
        result["meta"].update(instrumentType=instrument_type, adjustmentKey="none",
                              adjustment="指数点位（不复权）", volumeUnit="原始量",
                              source="通达信本地" + label + ("日线" if daily or period == "day" else "日线聚合" if period in ("week", "month") else "5分钟数据聚合"))
        if result["meta"].get("notice"):
            result["meta"]["notice"] = result["meta"]["notice"].replace("股票", label)
        return result

    def daily(self, board_id, history_days=None, cutoff_date=None, *, start_date=None):
        if history_days is not None and (type(history_days) is not int or not 1 <= history_days <= 960):
            raise DataError("日线历史范围须为1—960个交易日。")
        board = next((row for row in self.catalog()["indices"] if row["id"] == board_id), None)
        if not board:
            raise DataError("请选择有效的通达信参考指数。")
        exchange = board["exchange"]
        path = self.home / "vipdoc" / exchange / "lday" / (exchange + board["code"][:6] + ".day")
        if not path.is_file():
            raise DataError(f"{board['name']}（{board['code']}）缺少本地日线文件，请在通达信下载该指数日线。")
        as_of = self.clock()
        cutoff = as_of.date() - dt.timedelta(days=as_of.hour < 15)
        if cutoff_date is not None:
            cutoff = min(cutoff, cutoff_date)
        with self.lock:
            stat = path.stat()
            signature = (board_id, stat.st_size, stat.st_mtime_ns, as_of.year, cutoff.isoformat(), history_days,
                         start_date.isoformat() if start_date is not None else None)
            if signature not in self.cache:
                blob = path.read_bytes()
                if history_days is None:
                    rows = parse_daily(blob, cutoff, since=start_date or dt.date(as_of.year, 1, 1))
                else:
                    from market_data import MarketData
                    rows = MarketData._parse_daily_history(blob, cutoff, history_days)[-history_days:]
                updated = path.stat()
                if (updated.st_size, updated.st_mtime_ns) != (stat.st_size, stat.st_mtime_ns):
                    raise DataError("指数日线正在更新，请稍后重新生成分段。")
                self.cache[signature] = rows
                while len(self.cache) > 8:
                    self.cache.popitem(last=False)
            self.cache.move_to_end(signature)
            rows = self.cache[signature]
        return {**board, "dailySignature": hashlib.sha256(repr(signature).encode()).hexdigest(),
                "localUpdatedAt": dt.datetime.fromtimestamp(stat.st_mtime, as_of.tzinfo).isoformat(timespec="seconds")}, rows

    def marker_dates(self, payload):
        """Daily threshold events for charts, independent of market-statistics jobs."""
        as_of = self.clock()
        year = payload.get("year", as_of.year)
        if type(year) is not int or year != as_of.year:
            raise DataError("竖线只支持北京时间今年的指数日线。")
        start_date = dt.date(year, 1, 1)
        cutoff_date = as_of.date() - dt.timedelta(days=as_of.hour < 15)
        if "start" in payload or "end" in payload:
            try:
                if any(not isinstance(payload.get(key), str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", payload[key])
                       for key in ("start", "end")):
                    raise ValueError
                start_date, end_date = (dt.date.fromisoformat(payload[key]) for key in ("start", "end"))
                if start_date > end_date:
                    raise ValueError
            except ValueError:
                raise DataError("标记范围须提供有效的起止日期（YYYY-MM-DD），且开始日期不能晚于结束日期。") from None
            cutoff_date = min(cutoff_date, end_date)
        identities = payload.get("boardIds", [])
        if not isinstance(identities, list) or len(identities) > 1000 or any(not isinstance(key, str) for key in identities):
            raise DataError("请选择不超过1000个有效参考指数。")
        catalog = {row["id"]: row for row in self.catalog()["indices"]}
        if any(key not in catalog for key in identities):
            raise DataError("竖线包含已不存在的参考指数，请刷新指数列表。")
        board_values = payload.get("boardThresholds", {})
        category_values = payload.get("categoryThresholds", {})
        if not isinstance(board_values, dict) or len(board_values) > 1000 or any(key not in catalog for key in board_values):
            raise DataError("指数独立阈值须对应不超过1000个有效参考指数。")
        if not isinstance(category_values, dict) or set(category_values) - {"行业", "概念", "风格"}:
            raise DataError("分类阈值只支持行业、概念、风格。")
        board_thresholds = {key: thresholds_from({"thresholds": value}, allow_disabled=True) for key, value in board_values.items()}
        category_thresholds = {key: thresholds_from({"thresholds": value}, allow_disabled=True) for key, value in category_values.items()}
        if "thresholds" in payload:
            thresholds = thresholds_from(payload, allow_disabled=bool(board_values or category_values))
        elif "threshold" in payload:
            threshold = payload["threshold"]
            thresholds = thresholds_from({"thresholds": {"up": threshold, "down": threshold}})
        else:
            thresholds = thresholds_from({"thresholds": {"up": 5, "down": 5, "amplitude": 7}})
        effective_thresholds = {}
        for identity in dict.fromkeys(identities):
            category = catalog[identity]["category"]
            if category.startswith("行业"):
                category = "行业"
            effective_thresholds[identity] = board_thresholds.get(identity, category_thresholds.get(category, thresholds))
        if identities and all(all(value is None for value in conditions.values()) for conditions in effective_thresholds.values()):
            raise DataError("至少为一个所选指数启用上涨、下跌或振幅条件。")
        def serialize(conditions):
            return {key: float(value) if value is not None else None for key, value in conditions.items()}
        start, cutoff = start_date.isoformat(), cutoff_date.isoformat()
        series, boards, issues, calendar = {}, [], [], set()
        # A broad-market calendar detects missing index days without a statistics build.
        calendar_ids = [key for key in ("sh:000001", "sz:399006") if key in catalog]
        for key in dict.fromkeys([*calendar_ids, *identities]):
            try:
                board, rows = self.daily(key, cutoff_date=cutoff_date, start_date=start_date)
                calendar.update(row["date"] for row in rows)
                if key in identities:
                    series[key] = rows
                    boards.append({**board, "dataEnd": rows[-1]["date"] if rows else None})
            except (DataError, OSError) as exc:
                if key in identities:
                    issues.append({"boardId": key, "boardName": catalog[key]["name"], "reason": str(exc)})
        events = {}
        for board in boards:
            rows = series[board["id"]]
            if not rows or not any(start <= row["date"] <= cutoff for row in rows):
                issues.append({"boardId": board["id"], "boardName": board["name"], "reason": "所选范围没有已收盘的指数日线。"})
                continue
            _, signals, missing = daily_signals(rows, sorted(calendar), start, cutoff)
            issues.extend({**issue, "boardId": board["id"], "boardName": board["name"]} for issue in missing)
            for day, values in signals.items():
                change = values["up"]
                conditions = effective_thresholds[board["id"]]
                reasons = [key for key, threshold in conditions.items()
                           if threshold is not None and values[key] > threshold]
                if reasons:
                    events.setdefault(day, []).append({"boardId": board["id"], "name": board["name"],
                                                       "code": board["code"], "change": float(change),
                                                       "amplitude": float(values["amplitude"]), "reasons": reasons,
                                                       "thresholds": serialize(conditions),
                                                       "direction": "up" if change > 0 else "down" if change < 0 else "flat"})
        legacy_threshold = thresholds["up"] if thresholds["up"] == thresholds["down"] else None
        return {"year": year, "threshold": float(legacy_threshold) if legacy_threshold is not None else None,
                "thresholds": serialize(thresholds),
                "boardThresholds": {key: serialize(value) for key, value in board_thresholds.items()},
                "categoryThresholds": {key: serialize(value) for key, value in category_thresholds.items()},
                "effectiveThresholds": {key: serialize(value) for key, value in effective_thresholds.items()},
                "start": start, "end": cutoff,
                "markers": [{"date": day, "sources": events[day]} for day in sorted(events)],
                "boards": boards, "issues": issues, "meta": {"source": "通达信指数日线", "cutoff": cutoff}}

    def segments(self, payload, context):
        thresholds = thresholds_from(payload)
        board, rows = self.daily(payload.get("boardId"))
        if payload.get("boardSignature") is not None and payload["boardSignature"] != board["dailySignature"]:
            from market_stats import StatsNotReady
            raise StatsNotReady("指数日线已变化，请重新寻找参数。")
        result = split_dates(rows, context["dates"], context["start"], context["end"], thresholds)
        as_of = self.clock()
        cutoff = (as_of.date() - dt.timedelta(days=as_of.hour < 15)).isoformat()
        for segment in result["segments"]:
            segment["indexStats"] = self.range_metrics(rows, context["dates"], segment["start"], segment["end"])
            segment["following"] = self.following_metrics(rows, context["dates"], segment["triggerDate"], cutoff)
        return {**result, "version": context["version"], "board": board,
                "baseStart": context["start"], "baseEnd": context["end"],
                "boardDataEnd": rows[-1]["date"], "marketDataEnd": context["dates"][-1],
                "dataMeta": {"source": "通达信指数日线", "localUpdatedAt": board["localUpdatedAt"]},
                "thresholds": {key: float(value) if value is not None else None for key, value in thresholds.items()}}

    @staticmethod
    def following_metrics(rows, calendar, trigger, cutoff):
        if not trigger:
            return []
        following = [day for day in calendar if trigger < day <= cutoff]
        result = []
        mapped = {row["date"]: row for row in rows}
        for horizon in (1, 3, 6, 10):
            days = following[:horizon]
            complete = len(days) == horizon
            metrics, reason = period_metrics(mapped, days, trigger) if complete else (None, f"未满{horizon}个交易日，已观察{len(days)}日")
            result.append({"horizon": horizon, "triggerDate": trigger, "start": days[0] if days else None,
                           "end": days[-1] if days else None, "observedDays": len(days), "complete": complete,
                           "indexStats": {**(metrics or {key: None for key in INDEX_FIELDS}), "reason": reason}})
        return result

    @staticmethod
    def range_metrics(rows, calendar, start, end):
        days = [day for day in calendar if start <= day <= end]
        first = days[0] if days else start
        earlier = [day for day in calendar if day < first]
        previous = earlier[-1] if earlier else max((r["date"] for r in rows if r["date"] < first), default=None)
        metrics, reason = period_metrics({r["date"]: r for r in rows}, days, previous)
        return {**(metrics or {key: None for key in INDEX_FIELDS}), "reason": reason}
