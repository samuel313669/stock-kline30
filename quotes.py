"""Local, unadjusted quote snapshots. This module never fetches market data."""
from collections import OrderedDict
from contextlib import closing
import datetime as dt
import json
import math
from pathlib import Path
import re
import sqlite3
import threading

import numpy as np

from market_data import DataError, ROOT, TZ, now, valid_factor

FIELDS = ("latest", "changePct", "amplitude", "change", "previousClose", "open", "high", "low", "volume", "amount", "asOf")
DAILY = np.dtype([("date", "<u4"), ("open", "<u4"), ("high", "<u4"), ("low", "<u4"),
                  ("close", "<u4"), ("amount", "<f4"), ("volume", "<u4"), ("reserved", "<u4")])
MINUTE = np.dtype([("date", "<u2"), ("minute", "<u2"), ("open", "<f4"), ("high", "<f4"),
                   ("low", "<f4"), ("close", "<f4"), ("amount", "<f4"), ("volume", "<u4"), ("reserved", "<u4")])
SLOTS = (*range(575, 691, 5), *range(785, 901, 5))


def fingerprint(path):
    try:
        stat = path.stat()
        return stat.st_size, stat.st_mtime_ns
    except FileNotFoundError:
        return None


def stamp(value):
    try:
        if isinstance(value, str) and value.endswith("Z"):
            value = value[:-1] + "+00:00"
        parsed = dt.datetime.fromisoformat(value)
        return (parsed.replace(tzinfo=TZ) if parsed.tzinfo is None else parsed).timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return float("-inf")


class Quotes:
    def __init__(self, provider, boards=None, *, factor_path=None, clock=now):
        self.provider, self.boards, self.clock = provider, boards, clock
        self.factor_path = Path(factor_path) if factor_path else ROOT / ".cache/indicator-stats.sqlite"
        self._raw_cache, self._json_cache = OrderedDict(), OrderedDict()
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
                        try:
                            dates.add(dt.datetime.strptime(str(int(packed)), "%Y%m%d").date().isoformat())
                        except ValueError:
                            pass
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
                                try:
                                    dates.add(dt.datetime.strptime(str(int(packed)), "%Y%m%d").date().isoformat())
                                except ValueError:
                                    pass
                        except (OSError, DataError):
                            continue
                    dates = sorted(dates)
                signature, source = fallback_signature, "本地个股日线日期并集"
            with self._lock:
                self._calendar_cache = signature, dates
        return {"dates": [date for date in dates if date <= clock.date().isoformat()], "source": source,
                "asOf": clock.isoformat(timespec="seconds")}

    def _json(self, path):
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
            value = {}
        with self._lock:
            self._json_cache[path] = signature, value
            self._json_cache.move_to_end(path)
            while len(self._json_cache) > 12000:
                self._json_cache.popitem(last=False)
        return value

    def _factors(self, needs):
        """Resolve by record timestamp; equal timestamps favor the shared DB."""
        result = {}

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
                    dates = sorted({day for values in needs.values() for day in values})
                    for start in range(0, len(codes), 400):
                        batch = codes[start:start + 400]
                        for code, day, value, fetched in db.execute(
                                f"SELECT code,date,value,fetched FROM factors WHERE code IN ({','.join('?' for _ in batch)}) AND date IN ({','.join('?' for _ in dates)})", [*batch, *dates]):
                            add(code, day, value, fetched, 1)
            except sqlite3.Error:
                pass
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
        for code, dates in needs.items():
            for year in {day[:4] for day in dates}:
                data = self._json(directory / f"{code}-{year}.json")
                if data.get("source") == "Tushare" and data.get("code") == code and isinstance(data.get("factors"), dict):
                    for day in dates:
                        if day.startswith(year):
                            add(code, day, data["factors"].get(day), data.get("fetchedAt") or data.get("fetchedDate"), 0)
            for day in dates:
                if day in available_days:
                    days.setdefault(day, []).append(code)
        for day, codes in days.items():
            data = self._json(directory / "days" / f"{day}.json")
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
                rows = self._read(path, dtype)
                if dtype == DAILY:
                    limit = int((clock.date() - dt.timedelta(days=clock.hour < 15)).strftime("%Y%m%d"))
                    future = rows[rows["date"] > limit]
                    if len(future):
                        try:
                            day = dt.datetime.strptime(str(int(future["date"].min())), "%Y%m%d").date()
                            expiry = min(expiry, dt.datetime.combine(day, dt.time(15), TZ))
                        except ValueError:
                            pass
                    rows = rows[rows["date"] <= limit]
                    good = ((rows["low"] > 0) & (rows["low"] <= np.minimum(rows["open"], rows["close"]))
                            & (rows["high"] >= np.maximum(rows["open"], rows["close"])))
                    rows = rows[good]
                    for row in rows[np.argsort(rows["date"], kind="stable")][-3:]:
                        try:
                            day = dt.datetime.strptime(str(int(row["date"])), "%Y%m%d").date().isoformat()
                        except ValueError:
                            continue
                        daily.append({"date": day, "asOf": day + "T15:00:00+08:00", "latest": int(row["close"]) / 100,
                                      **{field: int(row[field]) / 100 for field in ("open", "high", "low")},
                                      "volume": int(row["volume"]), "amount": float(row["amount"]) if math.isfinite(float(row["amount"])) and row["amount"] >= 0 else None,
                                      "source": "daily", "missing": {}})
                else:
                    packed = (clock.year - 2004) * 2048 + clock.month * 100 + clock.day
                    valid_slot = np.isin(rows["minute"], SLOTS)
                    future = rows[valid_slot & ((rows["date"] > packed) | ((rows["date"] == packed) & (rows["minute"] > clock.hour * 60 + clock.minute)))]
                    if len(future):
                        order = np.lexsort((future["minute"], future["date"]))
                        row = future[order[0]]
                        try:
                            day = dt.date(int(row["date"]) // 2048 + 2004, int(row["date"]) % 2048 // 100, int(row["date"]) % 2048 % 100)
                            expiry = min(expiry, dt.datetime.combine(day, dt.time(int(row["minute"]) // 60, int(row["minute"]) % 60), TZ))
                        except ValueError:
                            pass
                    rows = rows[valid_slot & ((rows["date"] < packed) | ((rows["date"] == packed) & (rows["minute"] <= clock.hour * 60 + clock.minute)))]
                    for packed_day in np.unique(rows["date"])[-3:]:
                        try:
                            day = dt.date(int(packed_day) // 2048 + 2004, int(packed_day) % 2048 // 100, int(packed_day) % 2048 % 100).isoformat()
                        except ValueError:
                            continue
                        points = {int(row["minute"]): row for row in rows[rows["date"] == packed_day]}
                        good = {m: r for m, r in points.items() if all(math.isfinite(float(r[f])) and r[f] > 0 for f in ("open", "high", "low", "close"))
                                and r["low"] <= min(r["open"], r["close"]) and r["high"] >= max(r["open"], r["close"])}
                        if not good:
                            continue
                        last = max(good)
                        complete = sorted(good) == [m for m in SLOTS if m <= last]
                        reason = "当日5分钟记录缺段或价格无效，无法确认当日累计值。"
                        missing = {} if complete else {f: reason for f in ("open", "high", "low", "volume", "amount")}
                        minute.append({"date": day, "asOf": f"{day}T{last // 60:02}:{last % 60:02}:00+08:00",
                                       "latest": round(float(good[last]["close"]), 4),
                                       "open": round(float(good[575]["open"]), 4) if 575 in good else None,
                                       "high": round(max(float(r["high"]) for r in good.values()), 4) if complete else None,
                                       "low": round(min(float(r["low"]) for r in good.values()), 4) if complete else None,
                                       "volume": sum(int(r["volume"]) for r in good.values()) if complete else None,
                                       "amount": sum(float(r["amount"]) for r in good.values()) if complete and all(math.isfinite(float(r["amount"])) and r["amount"] >= 0 for r in good.values()) else None,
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
                                "volume": "通达信原始单位" if key.startswith("index-") else "股", "amount": "元", "changePct": "%", "amplitude": "%"}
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
                "units": {"price": "股票：元；原始指数：点", "volume": "股票：股；指数：通达信原始单位", "amount": "元", "changePct": "%", "amplitude": "%"},
                "previousCloseBasis": "上一有效交易日原始收盘价 × 上日因子 ÷ 报价日因子；原始指数使用原始昨收。"}
