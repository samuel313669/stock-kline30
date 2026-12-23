"""Local, unadjusted quote snapshots. This module never fetches market data."""
from collections import OrderedDict
from contextlib import closing
import datetime as dt
from functools import lru_cache
import json
import math
from pathlib import Path
import re
import sqlite3
import threading

import numpy as np

from market_data import DataError, TZ, now, valid_factor
from paths import CACHE_DIR
from rounding_bottom import classify_rounding_bottom
from turning_patterns import classify_turning_pattern

FIELDS = ("latest", "changePct", "bodyChangePct", "amplitude", "change", "previousClose", "open", "high", "low", "volume", "amount", "asOf")
DAILY = np.dtype([("date", "<u4"), ("open", "<u4"), ("high", "<u4"), ("low", "<u4"),
                  ("close", "<u4"), ("amount", "<f4"), ("volume", "<u4"), ("reserved", "<u4")])
MINUTE = np.dtype([("date", "<u2"), ("minute", "<u2"), ("open", "<f4"), ("high", "<f4"),
                   ("low", "<f4"), ("close", "<f4"), ("amount", "<f4"), ("volume", "<u4"), ("reserved", "<u4")])
SLOTS = (*range(575, 691, 5), *range(785, 901, 5))


@lru_cache(maxsize=32768)
def daily_date(value):
    try:
        return dt.datetime.strptime(str(value), "%Y%m%d").date()
    except ValueError:
        return None


@lru_cache(maxsize=32768)
def minute_date(value):
    try:
        return dt.date(value // 2048 + 2004, value % 2048 // 100, value % 2048 % 100)
    except ValueError:
        return None


def fingerprint(path):
    try:
        stat = path.stat()
        return stat.st_size, stat.st_mtime_ns
    except FileNotFoundError:
        return None


@lru_cache(maxsize=8192)
def _stamp(value):
    try:
        if isinstance(value, str) and value.endswith("Z"):
            value = value[:-1] + "+00:00"
        parsed = dt.datetime.fromisoformat(value)
        return (parsed.replace(tzinfo=TZ) if parsed.tzinfo is None else parsed).timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return float("-inf")


def stamp(value):
    return _stamp(value) if isinstance(value, str) else float("-inf")


class Quotes:
    def __init__(self, provider, boards=None, *, factor_path=None, clock=now):
        self.provider, self.boards, self.clock = provider, boards, clock
        self.factor_path = Path(factor_path) if factor_path else CACHE_DIR / "indicator-stats.sqlite"
        self._raw_cache, self._json_cache, self._minute_cache = OrderedDict(), OrderedDict(), OrderedDict()
        self._lock = threading.Lock()
        self._calendar_cache = None
        self._day_files = None

    def context(self, payload):
        clock = self.clock().astimezone(TZ)
        cutoff = payload.get("asOf")
        if cutoff is not None:
            if not isinstance(cutoff, str) or not math.isfinite(stamp(cutoff)):
                raise DataError("asOf 须为有效的北京时间截至时刻。")
            clock = min(clock, dt.datetime.fromtimestamp(stamp(cutoff), TZ))
        date = payload.get("date")
        if date in (None, "", "latest"):
            return clock, None
        try:
            if not isinstance(date, str) or dt.date.fromisoformat(date).isoformat() != date:
                raise ValueError()
            if date > clock.date().isoformat():
                raise ValueError()
        except ValueError:
            raise DataError("date 须为不晚于截至时刻的有效日期。") from None
        calendar = self.calendar(clock)["dates"]
        dates = [day for day in calendar if day <= date]
        actual = dates[-1] if dates else date
        if actual == clock.date().isoformat() and clock.hour < 15:
            raise DataError("所选交易日尚未收盘，请切换最新查看暂态数据。")
        end = dt.datetime.combine(dt.date.fromisoformat(actual), dt.time(15), TZ)
        return min(clock, end), actual

    def calendar(self, clock=None):
        clock = clock or self.clock().astimezone(TZ)
        main = [("sh", "000001"), ("sz", "399001"), ("sz", "399006"), ("bj", "899050")]
        paths = [self.provider.home / "vipdoc" / ex / "lday" / f"{ex}{code}.day" for ex, code in main]
        paths = [path for path in paths if path.is_file()]
        source = "主要指数本地日线"
        if not paths:
            paths = [self.provider.home / "vipdoc" / s["exchange"] / "lday" / (s["exchange"] + s["key"] + ".day")
                     for s in self.provider.catalog()["stocks"]]
            source = "本地个股日线日期并集"
        signature = tuple((str(path), fingerprint(path)) for path in paths)
        with self._lock:
            cached = self._calendar_cache
        if cached and cached[0] == signature:
            dates = cached[1]
        else:
            dates = set()
            for path in paths:
                try:
                    for packed in np.unique(self._read(path, DAILY)["date"]):
                        day = daily_date(int(packed))
                        if day is not None:
                            dates.add(day.isoformat())
                except (OSError, DataError):
                    continue
            dates = sorted(dates)
            if not dates and source == "主要指数本地日线":
                fallback = [self.provider.home / "vipdoc" / s["exchange"] / "lday" / (s["exchange"] + s["key"] + ".day")
                            for s in self.provider.catalog()["stocks"]]
                fallback_signature = signature + tuple((str(path), fingerprint(path)) for path in fallback)
                with self._lock:
                    previous = self._calendar_cache
                if previous and previous[0] == fallback_signature:
                    dates = previous[1]
                else:
                    dates = set()
                    for path in fallback:
                        try:
                            for packed in np.unique(self._read(path, DAILY)["date"]):
                                day = daily_date(int(packed))
                                if day is not None:
                                    dates.add(day.isoformat())
                        except (OSError, DataError):
                            continue
                    dates = sorted(dates)
                signature, source = fallback_signature, "本地个股日线日期并集"
            with self._lock:
                self._calendar_cache = signature, dates
        return {"dates": [date for date in dates if date <= clock.date().isoformat()], "source": source,
                "asOf": clock.isoformat(timespec="seconds")}

    def _json(self, path, *, cache_status=None):
        signature = fingerprint(path)
        if signature is None:
            return {}
        with self._lock:
            cached = self._json_cache.get(path)
            if cached and cached[0] == signature:
                return cached[1]
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(value, dict):
                value = {}
        except (OSError, ValueError):
            if cache_status is not None:
                cache_status["complete"] = False
            return {}  # A transient read failure must not become a cached absence.
        if fingerprint(path) != signature:
            if cache_status is not None:
                cache_status["complete"] = False
            return value
        with self._lock:
            self._json_cache[path] = signature, value
            self._json_cache.move_to_end(path)
            while len(self._json_cache) > 12000:
                self._json_cache.popitem(last=False)
        return value

    def _factors(self, needs, *, cache_status=None):
        """Resolve by record timestamp; equal timestamps favor the shared DB."""
        result = {}
        if cache_status is not None:
            cache_status["complete"] = True

        def add(code, day, value, fetched, priority):
            if day not in needs.get(code, ()) or not valid_factor(day, value):
                return
            identity, version = (code, day), (stamp(fetched), priority)
            if identity not in result or version > result[identity][0]:
                result[identity] = version, value

        if self.factor_path.is_file():
            try:
                with closing(sqlite3.connect(self.factor_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
                    codes = list(needs)
                    for start in range(0, len(codes), 400):
                        batch = codes[start:start + 400]
                        dates = sorted({day for code in batch for day in needs[code]})
                        if not dates:
                            continue
                        select = "SELECT code,date,value,fetched FROM factors WHERE "
                        queries = []
                        if len(dates) <= 32:
                            queries.append((select + f"code IN ({','.join('?' for _ in batch)}) AND date IN ({','.join('?' for _ in dates)})", [*batch, *dates]))
                        else:
                            # Large IN sets probe every code/date pair. Dense daily
                            # histories use one indexed range per code instead;
                            # add() still excludes unrequested dates and bad values.
                            for code in batch:
                                requested = sorted(needs[code])
                                if not requested:
                                    continue
                                try:
                                    span = (dt.date.fromisoformat(requested[-1]) - dt.date.fromisoformat(requested[0])).days + 1
                                except (TypeError, ValueError):
                                    span = math.inf
                                if span <= len(requested) * 4:
                                    queries.append((select + "code=? AND date>=? AND date<=?", [code, requested[0], requested[-1]]))
                                else:
                                    queries.append((select + f"code=? AND date IN ({','.join('?' for _ in requested)})", [code, *requested]))
                        for query, parameters in queries:
                            for code, day, value, fetched in db.execute(query, parameters):
                                add(code, day, value, fetched, 1)
            except sqlite3.Error:
                if cache_status is not None:
                    cache_status["complete"] = False
        directory = self.provider.cache_dir
        day_directory = directory / "days"
        day_signature = fingerprint(day_directory)
        with self._lock:
            known = self._day_files
        if known and known[0] == day_signature:
            available_days = known[1]
        else:
            available_days = {path.stem for path in day_directory.glob("*.json")} if day_signature else set()
            with self._lock:
                self._day_files = day_signature, available_days
        days = {}
        current_year = str(self.clock().astimezone(TZ).year)
        for code, dates in needs.items():
            years = {}
            for day in dates:
                years.setdefault(day[:4], []).append(day)
            if current_year not in years or len(years) > 1:
                years[current_year] = list(dates)
            for year, year_dates in years.items():
                data = self._json(directory / f"{code}-{year}.json", cache_status=cache_status)
                if data.get("source") == "Tushare" and data.get("code") == code and isinstance(data.get("factors"), dict):
                    fetched = data.get("baseFetchedAt") or data.get("fetchedAt") or data.get("fetchedDate")
                    per_date = data.get("dateFetchedAt") if isinstance(data.get("dateFetchedAt"), dict) else {}
                    for day in year_dates:
                        day_fetched = per_date.get(day) if isinstance(per_date.get(day), str) else fetched
                        add(code, day, data["factors"].get(day), day_fetched, 0)
            for day in dates:
                if day in available_days:
                    days.setdefault(day, []).append(code)
        for day, codes in days.items():
            data = self._json(directory / "days" / f"{day}.json", cache_status=cache_status)
            if data.get("source") == "Tushare" and data.get("date") == day and isinstance(data.get("factors"), dict):
                for code in codes:
                    add(code, day, data["factors"].get(code), data.get("fetchedAt"), 0)
        return {identity: entry[1] for identity, entry in result.items()}

    @staticmethod
    def _read(path, dtype):
        before = fingerprint(path)
        if before is None:
            return np.empty(0, dtype=dtype)
        blob = path.read_bytes()
        if len(blob) % 32 or fingerprint(path) != before:
            raise DataError("行情文件正在写入或不完整，请稍后刷新报价。")
        return np.frombuffer(blob, dtype=dtype)

    def latest_date(self, stock, clock):
        """Find the same quote date without building prices, totals or previous closes.

        Return the input signature and validity interval for the analysis input
        cache. Existing quote snapshots are shared; failed reads stay retryable.
        """
        exchange, code = stock["exchange"], stock["code"][:6]
        root = self.provider.home / "vipdoc" / exchange
        daily_path, minute_path = root / "lday" / f"{exchange}{code}.day", root / "fzline" / f"{exchange}{code}.lc5"
        signature = fingerprint(daily_path), fingerprint(minute_path)
        with self._lock:
            cached = self._raw_cache.get((exchange, code))
            if cached and cached[0] == signature and cached[1] <= clock < cached[2]:
                return (*cached[:3], cached[3]["date"])
        # All stored availability boundaries are on five-minute slots, including
        # 15:00 daily closes. Never reuse a later snapshot for an earlier cutoff.
        expiry = clock.replace(second=0, microsecond=0, minute=clock.minute // 5 * 5) + dt.timedelta(minutes=5)
        day, complete = None, True
        try:
            rows = self._read(daily_path, DAILY)
            limit = int((clock.date() - dt.timedelta(days=clock.hour < 15)).strftime("%Y%m%d"))
            valid = ((rows["date"] <= limit) & (rows["low"] > 0)
                     & (rows["low"] <= np.minimum(rows["open"], rows["close"]))
                     & (rows["high"] >= np.maximum(rows["open"], rows["close"])))
            # Match _raw's last three valid records before validating dates,
            # including repeated and malformed records.
            for packed_day in np.sort(rows["date"][valid])[-3:]:
                parsed = daily_date(int(packed_day))
                if parsed is not None:
                    day = parsed.isoformat()
        except (OSError, DataError):
            complete = False
        try:
            rows = self._read(minute_path, MINUTE)
            packed = (clock.year - 2004) * 2048 + clock.month * 100 + clock.day
            valid_slot = np.isin(rows["minute"], SLOTS)
            available = valid_slot & ((rows["date"] < packed) | ((rows["date"] == packed) & (rows["minute"] <= clock.hour * 60 + clock.minute)))
            for packed_day in np.unique(rows["date"][available])[-3:][::-1]:
                parsed = minute_date(int(packed_day))
                if parsed is None or day is not None and parsed.isoformat() <= day:
                    continue
                points = rows[available & (rows["date"] == packed_day)][::-1]
                # The last duplicate slot wins even when its price is invalid.
                points = points[np.unique(points["minute"], return_index=True)[1]]
                prices = np.column_stack([points[field] for field in ("open", "high", "low", "close")])
                good = (np.all(np.isfinite(prices) & (prices > 0), axis=1)
                        & (points["low"] <= np.minimum(points["open"], points["close"]))
                        & (points["high"] >= np.maximum(points["open"], points["close"])))
                if np.any(good):
                    day = parsed.isoformat()
                    break
        except (OSError, DataError):
            complete = False
        if not complete or signature != (fingerprint(daily_path), fingerprint(minute_path)):
            expiry = clock  # Keep partial results out of the reusable cache.
        return signature, clock, expiry, day

    def _raw(self, stock, clock, refresh):
        exchange, code = stock["exchange"], stock["code"][:6]
        root = self.provider.home / "vipdoc" / exchange
        daily_path, minute_path = root / "lday" / f"{exchange}{code}.day", root / "fzline" / f"{exchange}{code}.lc5"
        signature = fingerprint(daily_path), fingerprint(minute_path)
        identity = exchange, code
        with self._lock:
            cached = self._raw_cache.get(identity)
            if not refresh and cached and cached[0] == signature and cached[1] <= clock < cached[2]:
                return cached[3]
        # Expire at the next stored record's availability, even if the file is unchanged.
        expiry = clock + dt.timedelta(days=1)
        daily, minute, issues = [], [], []
        for path, dtype in ((daily_path, DAILY), (minute_path, MINUTE)):
            try:
                if dtype == MINUTE:
                    packed = (clock.year - 2004) * 2048 + clock.month * 100 + clock.day
                    cutoff = packed, clock.hour * 60 + clock.minute
                    daily_days = sorted({r["date"] for r in daily})

                    def covered(day):
                        return day is None or day in daily_days or (len(daily_days) >= 2 and day < daily_days[-2])

                    with self._lock:
                        cached_minutes = self._minute_cache.get(identity)
                    # The cached summary describes the entire validated file. Once
                    # its last slot is available and all candidate days are covered
                    # by daily closes, changing dates needs no minute-file reread.
                    if (not refresh and cached_minutes and cached_minutes[0] == signature[1]
                            and cached_minutes[1] <= cutoff and all(covered(day) for day in cached_minutes[2])):
                        continue
                rows = self._read(path, dtype)
                if dtype == DAILY:
                    limit = int((clock.date() - dt.timedelta(days=clock.hour < 15)).strftime("%Y%m%d"))
                    future = rows[rows["date"] > limit]
                    if len(future):
                        day = daily_date(int(future["date"].min()))
                        if day is not None:
                            expiry = min(expiry, dt.datetime.combine(day, dt.time(15), TZ))
                    rows = rows[rows["date"] <= limit]
                    good = ((rows["low"] > 0) & (rows["low"] <= np.minimum(rows["open"], rows["close"]))
                            & (rows["high"] >= np.maximum(rows["open"], rows["close"])))
                    rows = rows[good]
                    ordered_rows = rows[np.argsort(rows["date"], kind="stable")]
                    if len(ordered_rows):
                        last_for_day = np.concatenate([ordered_rows["date"][:-1] != ordered_rows["date"][1:], [True]])
                        ordered_rows = ordered_rows[last_for_day][-3:]
                    for packed_day, opening, high, low, close, amount, volume, _ in ordered_rows.tolist():
                        parsed = daily_date(packed_day)
                        if parsed is None:
                            continue
                        day = parsed.isoformat()
                        daily.append({"date": day, "asOf": day + "T15:00:00+08:00", "latest": close / 100,
                                      "open": opening / 100, "high": high / 100, "low": low / 100,
                                      "volume": volume, "amount": amount if math.isfinite(amount) and amount >= 0 else None,
                                      "source": "daily", "missing": {}})
                else:
                    valid_slot = np.isin(rows["minute"], SLOTS)
                    file_days = np.unique(rows["date"][valid_slot])
                    if len(file_days):
                        last_day = int(file_days[-1])
                        last_slot = int(rows["minute"][valid_slot & (rows["date"] == last_day)].max())
                        last_available = last_day, last_slot
                    else:
                        last_available = -1, -1
                    days = [minute_date(int(day)) for day in file_days[-3:]]
                    summary = signature[1], last_available, tuple(day.isoformat() if day is not None else None for day in days)
                    if fingerprint(path) == signature[1]:
                        with self._lock:
                            self._minute_cache[identity] = summary
                            self._minute_cache.move_to_end(identity)
                            while len(self._minute_cache) > 6000:
                                self._minute_cache.popitem(last=False)
                    future = rows[valid_slot & ((rows["date"] > packed) | ((rows["date"] == packed) & (rows["minute"] > clock.hour * 60 + clock.minute)))]
                    if len(future):
                        order = np.lexsort((future["minute"], future["date"]))
                        row = future[order[0]]
                        day = minute_date(int(row["date"]))
                        if day is not None:
                            expiry = min(expiry, dt.datetime.combine(day, dt.time(int(row["minute"]) // 60, int(row["minute"]) % 60), TZ))
                    available = valid_slot & ((rows["date"] < packed) | ((rows["date"] == packed) & (rows["minute"] <= clock.hour * 60 + clock.minute)))
                    available_days = file_days[file_days < packed].tolist()
                    if np.any(available & (rows["date"] == packed)):
                        available_days.append(packed)
                    for packed_day in available_days[-3:]:
                        parsed = minute_date(int(packed_day))
                        if parsed is None:
                            continue
                        day = parsed.isoformat()
                        # A closed daily bar wins every minute bar on the same day.
                        # Days before two existing daily closes cannot supply either
                        # the latest quote or its previous close. Still read and
                        # validate the minute file above, preserving warnings/expiry.
                        if covered(day):
                            continue
                        points = {r[1]: r for r in rows[available & (rows["date"] == packed_day)].tolist()}
                        good = {}
                        for m, r in points.items():
                            _, _, opening, high, low, close, _, _, _ = r
                            if (all(math.isfinite(v) and v > 0 for v in (opening, high, low, close))
                                    and low <= min(opening, close) and high >= max(opening, close)):
                                good[m] = r
                        if not good:
                            continue
                        last = max(good)
                        complete = sorted(good) == [m for m in SLOTS if m <= last]
                        reason = "当日5分钟记录缺段或价格无效，无法确认当日累计值。"
                        missing = {} if complete else {f: reason for f in ("open", "high", "low", "volume", "amount")}
                        minute.append({"date": day, "asOf": f"{day}T{last // 60:02}:{last % 60:02}:00+08:00",
                                       "latest": round(good[last][5], 4),
                                       "open": round(good[575][2], 4) if 575 in good else None,
                                       "high": round(max(r[3] for r in good.values()), 4) if complete else None,
                                       "low": round(min(r[4] for r in good.values()), 4) if complete else None,
                                       "volume": sum(r[7] for r in good.values()) if complete else None,
                                       "amount": sum(r[6] for r in good.values()) if complete and all(math.isfinite(r[6]) and r[6] >= 0 for r in good.values()) else None,
                                       "source": "minute", "missing": missing})
                        if 575 in good:
                            minute[-1]["missing"].pop("open", None)
            except (OSError, DataError) as exc:
                issues.append(str(exc))
        sources = sorted([*minute, *daily], key=lambda r: (r["asOf"], r["source"] == "daily"))
        if not sources:
            raise DataError("；".join(issues) or "没有已收盘日线或完整5分钟记录，请下载本地行情。")
        quote = {**sources[-1], "missing": dict(sources[-1]["missing"])}
        previous = [r for r in sources if r["date"] < quote["date"] and r["asOf"][11:16] == "15:00" and r["source"] in ("daily", "minute")]
        quote["previous"] = previous[-1] if previous else None
        if issues:
            quote["warnings"] = issues
            expiry = clock
        elif (fingerprint(daily_path), fingerprint(minute_path)) != signature:
            expiry = clock
        with self._lock:
            self._raw_cache[identity] = signature, clock, expiry, quote
            self._raw_cache.move_to_end(identity)
            while len(self._raw_cache) > 6000:
                self._raw_cache.popitem(last=False)
        return quote

    def query(self, payload):
        codes = payload.get("codes")
        if not isinstance(codes, list) or len(codes) > 6000:
            raise DataError("codes 必须是最多6000个对象的数组。")
        if "refresh" in payload and type(payload["refresh"]) is not bool:
            raise DataError("refresh 必须为布尔值。")
        clock, target = self.context(payload)
        catalog = {s["key"]: s for s in self.provider.catalog()["stocks"]}
        if self.boards and any(isinstance(c, dict) and re.fullmatch(r"index-(sh|sz|bj)-\d{6}", str(c.get("key", ""))) for c in codes):
            try:
                catalog.update({"index-" + s["id"].replace(":", "-"): s for s in self.boards.catalog()["indices"]})
            except DataError:
                pass
        rows, needs = [], {}
        for descriptor in codes:
            key = descriptor.get("key") if isinstance(descriptor, dict) else None
            row = {"key": key, **dict.fromkeys(FIELDS), "missing": {}}
            try:
                if isinstance(key, str) and re.fullmatch(r"index-industry-(equal|median)-[XT]\d+", key):
                    raise DataError("合成指数需在K线视图计算，报价表不启动合成任务。")
                stock = catalog.get(key) if isinstance(key, str) else None
                if not stock:
                    raise DataError("对象不在本地股票或原始指数目录中。")
                raw = self._raw(stock, clock, payload.get("refresh", False))
                if target and raw["date"] != target:
                    raise DataError("目标交易日缺少行情，不使用之前交易日的报价或指标。")
                row.update({k: v for k, v in raw.items() if k != "previous"}, code=stock["code"], name=stock["name"])
                row["units"] = {"price": "点" if key.startswith("index-") else "元",
                                "volume": "通达信原始单位" if key.startswith("index-") else "股", "amount": "元", "changePct": "%", "bodyChangePct": "%", "amplitude": "%"}
                row["missing"] = dict(raw["missing"])
                row["provisional"] = raw["date"] == clock.date().isoformat() and clock.hour < 15
                previous = raw["previous"]
                row["previousDate"] = previous["date"] if previous else None
                row["rawPreviousClose"] = previous["latest"] if previous else None
                if previous:
                    if key.startswith("index-"):
                        row["previousClose"] = previous["latest"]
                    else:
                        needs.setdefault(stock["code"], set()).update((previous["date"], raw["date"]))
                else:
                    row["missing"]["previousClose"] = "缺少上一有效交易日原始收盘价。"
            except Exception as exc:
                row["missing"] = dict.fromkeys(FIELDS, str(exc) if isinstance(exc, (DataError, OSError)) else "该对象本地报价读取失败。")
            rows.append(row)
        factors = self._factors(needs)
        for row in rows:
            if row.get("rawPreviousClose") is not None and row["previousClose"] is None:
                old, current = factors.get((row["code"], row["previousDate"])), factors.get((row["code"], row["date"]))
                if old is not None and current is not None:
                    reference = row["rawPreviousClose"] * (old / current)
                    if math.isfinite(reference) and reference > 0:
                        row["previousClose"] = reference
                    else:
                        row["missing"]["previousClose"] = "因子修正后的昨收超出有效数值范围。"
                else:
                    row["missing"]["previousClose"] = "本地缓存缺少昨收日或报价日复权因子；报价不会联网补因子。"
            if row["open"] is not None and row["open"] > 0 and row["latest"] is not None:
                row["bodyChangePct"] = (row["latest"] / row["open"] - 1) * 100
            else:
                row["missing"]["bodyChangePct"] = row["missing"].get("open", "当日开盘价或收盘价缺失／无效。")
            if row["previousClose"] is not None:
                row["change"] = row["latest"] - row["previousClose"]
                row["changePct"] = row["change"] / row["previousClose"] * 100
                if row["high"] is not None and row["low"] is not None:
                    row["amplitude"] = (row["high"] - row["low"]) / row["previousClose"] * 100
            if row["amplitude"] is None:
                reasons = [row["missing"][field] for field in ("previousClose", "high", "low") if row["missing"].get(field)]
                if reasons:
                    row["missing"].setdefault("amplitude", "；".join(dict.fromkeys(reasons)))
            for field in FIELDS:
                if isinstance(row[field], float) and not math.isfinite(row[field]):
                    row[field] = None
                if row[field] is None:
                    row["missing"].setdefault(field, row["missing"].get("previousClose", "本地行情缺少有效数值。") if field in ("change", "changePct") else "本地行情缺少有效数值。")
        return {"rows": rows, "queriedAt": clock.isoformat(timespec="seconds"), "date": target,
                "units": {"price": "股票：元；原始指数：点", "volume": "股票：股；指数：通达信原始单位", "amount": "元", "changePct": "%", "bodyChangePct": "%", "amplitude": "%"},
                "previousCloseBasis": "上一有效交易日原始收盘价 × 上日因子 ÷ 报价日因子；原始指数使用原始昨收。"}

    def patterns(self, payload):
        """Classify turning/rounding-bottom patterns from cache-only daily bars."""
        codes = payload.get("codes")
        if not isinstance(codes, list) or len(codes) > 200:
            raise DataError("codes 必须是最多200个对象的数组。")
        window = payload.get("window", 60)
        if type(window) is not int or not 20 <= window <= 360:
            raise DataError("window 必须是20至360之间的整数。")
        adjust = payload.get("adjust", "qfq")
        if adjust not in ("qfq", "hfq", "none"):
            raise DataError("adjust 必须为 qfq、hfq 或 none。")
        clock, target = self.context(payload)
        limit_iso = target if target is not None else (clock.date() - dt.timedelta(days=clock.hour < 15)).isoformat()
        limit = int(limit_iso.replace("-", ""))
        closed_calendar = [day for day in self.calendar(clock)["dates"] if day <= limit_iso]
        expected_timeline = closed_calendar[-window:] if len(closed_calendar) >= window else None
        catalog = {s["key"]: s for s in self.provider.catalog()["stocks"]}
        keys = [item.get("key") if isinstance(item, dict) else item for item in codes]
        series_by_key, errors_by_key, needs = {}, {}, {}
        for key in keys:
            if not isinstance(key, str) or key not in catalog:
                continue
            if key in series_by_key or key in errors_by_key:
                continue
            stock = catalog[key]
            daily_path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{key}.day"
            try:
                raw_rows = self._read(daily_path, DAILY)
            except (OSError, DataError) as exc:
                errors_by_key[key] = str(exc)
                continue
            if not len(raw_rows):
                errors_by_key[key] = "本地缺少该股票日线文件。"
                continue
            if expected_timeline is None:
                if target is not None and target not in closed_calendar:
                    errors_by_key[key] = f"截至{target}当日无有效收盘记录，不能用更早日期替代。"
                else:
                    errors_by_key[key] = f"共同交易日历不足{window}根，无法判断形态。"
                continue
            if target is not None and expected_timeline[-1] != target:
                errors_by_key[key] = f"截至{target}当日无有效收盘记录，不能用更早日期替代。"
                continue
            up_to = raw_rows[raw_rows["date"] <= limit]
            if not len(up_to):
                errors_by_key[key] = "截至目标日暂无有效日线记录。"
                continue
            by_day = {}
            for packed_day, opening, high, low, close, _, _, _ in up_to[np.argsort(up_to["date"], kind="stable")].tolist():
                parsed = daily_date(int(packed_day))
                if parsed is not None:
                    valid_ohlc = low > 0 and low <= min(opening, close) and high >= max(opening, close)
                    by_day[parsed.isoformat()] = (close / 100) if valid_ohlc else None
            if not by_day:
                errors_by_key[key] = "截至目标日暂无有效日线记录。"
                continue
            if target is not None and target not in by_day:
                errors_by_key[key] = f"截至{target}当日无有效收盘记录，不能用更早日期替代。"
                continue
            if expected_timeline[-1] not in by_day:
                errors_by_key[key] = f"截至{expected_timeline[-1]}停牌或无有效收盘记录，不能用更早日期替代。"
                continue
            missing_days = [day for day in expected_timeline if day not in by_day]
            if missing_days:
                first_day = min(by_day)
                if all(day < first_day for day in missing_days):
                    errors_by_key[key] = f"需要最近{window}根日线，已加载仅{window - len(missing_days)}根。"
                else:
                    errors_by_key[key] = f"区间存在停牌或日线缺失（{len(missing_days)}个交易日），不能跨缺口判断形态。"
                continue
            ordered = [(day, by_day[day]) for day in expected_timeline]
            if any(price is None for _, price in ordered):
                errors_by_key[key] = "区间日线存在异常价格记录，不能跨缺口判断形态。"
                continue
            series_by_key[key] = (stock["code"], ordered)
            if adjust != "none":
                needs.setdefault(stock["code"], set()).update(day for day, _ in ordered)
        factors = self._factors(needs) if needs else {}
        results = []
        for key in keys:
            entry = {"key": key, "status": "unavailable", "matched": False, "type": None, "label": "不可判断",
                     "side": None, "fitPct": None, "depthPct": None, "recoveryPct": None, "bottomWidthPct": None,
                     "reason": "", "roundingBottom": None}
            if not isinstance(key, str) or key not in catalog:
                entry["reason"] = "形态扫描仅支持本地目录中的个股。"
                results.append(entry)
                continue
            if key in errors_by_key or key not in series_by_key:
                entry["reason"] = errors_by_key.get(key, "缺少有效日线记录。")
                results.append(entry)
                continue
            code, ordered = series_by_key[key]
            timeline = [day for day, _ in ordered]
            closes = {}
            missing_factor = False
            anchor_factor = factors.get((code, timeline[-1])) if adjust == "qfq" else 1.0
            if adjust != "none" and not valid_factor(timeline[-1], anchor_factor):
                missing_factor = True
            else:
                for day, price in ordered:
                    factor = factors.get((code, day)) if adjust != "none" else 1.0
                    if adjust != "none" and not valid_factor(day, factor):
                        missing_factor = True
                        break
                    closes[day] = price * (factor / anchor_factor if adjust == "qfq" else factor)
            if missing_factor:
                entry["reason"] = "本地缓存缺少区间复权因子，不能跨缺口或混入原价判断形态。"
                results.append(entry)
                continue
            bottom = classify_rounding_bottom(timeline, closes, window)
            turning = classify_turning_pattern(timeline, closes, window, bottom)
            primary = turning["patterns"][0] if turning.get("patterns") else None
            entry.update({
                "status": turning.get("status", "none"),
                "matched": bool(turning.get("matched")),
                "type": turning.get("type"),
                "label": primary["label"] if primary else ("未命形态" if turning.get("status") == "none" else "不可判断"),
                "side": turning.get("side"),
                "fitPct": primary.get("fitPct") if primary else None,
                "depthPct": primary.get("amplitudePct") if primary else None,
                "recoveryPct": primary.get("recoveryPct") if primary else None,
                "bottomWidthPct": bottom.get("bottomWidthPct"),
                "reason": turning.get("reason", ""),
                "roundingBottom": {
                    "status": bottom.get("status"),
                    "matched": bool(bottom.get("matched")),
                    "fitPct": bottom.get("fitPct"),
                    "reason": bottom.get("reason", ""),
                },
            })
            results.append(entry)
        return {"date": target, "asOf": clock.isoformat(timespec="seconds"),
                "window": window, "adjust": adjust, "rows": results}
