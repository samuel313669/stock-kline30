"""Tongdaxin local A-share catalogue/minute files + Tushare adjustment factors."""
from __future__ import annotations

import datetime as dt
from fractions import Fraction
import json
import math
import os
from pathlib import Path
import re
import struct
import threading
import time

import numpy as np
from runtime_support import NetworkGate, redact, write_json_cache
from search_utils import pinyin_search_keys, pinyin_search_sources
from factor_policy import CACHE_ONLY_ERROR, local_time, updated_today, updates_allowed
from paths import CACHE_DIR, ROOT

TZ = dt.timezone(dt.timedelta(hours=8))
EXCHANGES = {"sh": "上海", "sz": "深圳", "bj": "北京"}
PATTERNS = {"sh": r"6[08]\d{4}", "sz": r"(?:00[0-3]|30[01])\d{3}", "bj": r"(?:92|83|87|88|43)\d{4}"}
ADJUSTMENTS = {"qfq": "前复权", "hfq": "后复权", "none": "不复权"}
ENDS = (600, 630, 660, 690, 810, 840, 870, 900)
MINUTE_PERIODS = (5, 15, 30, 60, 120)
CHART_PERIODS = {str(value) for value in MINUTE_PERIODS} | {"day", "week", "month"}
MAX_DAILY_HISTORY = 3840
BACKFILL_COOLDOWN = dt.timedelta(minutes=5)
FACTOR_PAGE_SIZE = 6000


class DataError(Exception):
    pass


def now():
    return dt.datetime.now(TZ)


def valid_factor(day, value):
    try:
        return (isinstance(day, str) and dt.date.fromisoformat(day).isoformat() == day
                and type(value) in (int, float) and math.isfinite(value) and value > 0)
    except (TypeError, ValueError, OverflowError):
        return False


def factor_cache_fingerprint(path):
    try:
        stat = Path(path).stat()
    except OSError:
        return None
    return [stat.st_size, stat.st_mtime_ns]


def backfill_error(reason, failed_at):
    retry_at = failed_at + BACKFILL_COOLDOWN
    return (f"复权因子补齐失败：{redact(reason)} 自动补齐冷却5分钟，可在北京时间"
            f"{retry_at:%Y-%m-%d %H:%M:%S}后再试；点击“刷新行情”或“重试”可立即重试，"
            "也可切换不复权查看。")


def find_tdx_home():
    configured = os.environ.get("TDX_HOME")
    candidates = [Path(configured)] if configured else [Path("D:/new_tdx"), Path("C:/new_tdx"), Path("D:/通达信")]
    for candidate in candidates:
        if (candidate / "T0002/hq_cache").is_dir():
            return candidate
    raise DataError("未找到通达信目录，请设置 TDX_HOME 后重启服务。")


def read_tnf(path, exchange, *, pattern=None):
    """Read TDX securities; default to A-shares, or an explicit index pattern.

    s.tnf: 50-byte header, 360-byte records; m.tnf: 314-byte records.
    """
    size, name_offset = (360, 31) if path.name.endswith("s.tnf") else (314, 23)
    blob = path.read_bytes()
    if len(blob) < 50 or (len(blob) - 50) % size:
        raise DataError(f"通达信股票目录格式不完整：{path.name}，请更新通达信行情后重试。")
    rows = []
    for offset in range(50, len(blob), size):
        row = blob[offset:offset + size]
        code = row[:6].decode("ascii", errors="ignore")
        if not re.fullmatch(PATTERNS[exchange] if pattern is None else pattern, code):
            continue
        name = row[name_offset:name_offset + 32].split(b"\0", 1)[0].decode("gbk", errors="replace").strip()
        if name:
            rows.append({"key": code, "code": f"{code}.{exchange.upper()}", "name": name,
                         "exchange": exchange, "market": EXCHANGES[exchange],
                         "searchKeys": list(pinyin_search_keys(name)),
                         "searchPinyin": pinyin_search_sources(name)})
    return rows


def read_minute_bars(path, year, as_of=None, metadata=None, *, minutes=30, start_date=None):
    """Aggregate complete, unadjusted 5-minute records within trading sessions.

    Modern TDX .lc5 stores float OHLC, float amount and uint32 volume (shares).
    Do not bridge missing 5-minute intervals or fabricate an unfinished candle.
    A None year reads all historical years in one pass, still clipped by as_of.
    """
    if minutes not in MINUTE_PERIODS:
        raise DataError("分钟周期仅支持5、15、30、60、120分钟。")
    ends = (*range(570 + minutes, 691, minutes), *range(780 + minutes, 901, minutes))
    as_of = as_of or now()
    if metadata is not None:
        metadata["nextRecordAt"] = None
    blob = path.read_bytes()
    if len(blob) % 32:
        raise DataError("通达信分钟文件正在写入或不完整，请稍后重试。")
    as_of_date, as_of_minute = as_of.date(), as_of.hour * 60 + as_of.minute
    dates, buckets, next_record = {}, {}, None
    intervals = {minute: end for end in ends for minute in range(end - minutes + 5, end + 1, 5)}
    for packed, minute, o, h, low, c, amount, volume, reserved in struct.iter_unpack("<HHfffffII", blob):
        record_year = packed // 2048 + 2004
        if year is not None and record_year != year:
            continue
        if packed not in dates:
            md = packed % 2048
            try:
                day = dt.date(record_year, md // 100, md % 100)
            except ValueError as exc:
                raise DataError("通达信分钟文件含无效日期。") from exc
            dates[packed] = (day, day.isoformat())
        day, date = dates[packed]
        if start_date is not None and day < start_date:
            continue
        if day > as_of_date or (day == as_of_date and minute > as_of_minute):
            if metadata is not None and 0 <= minute < 1440:
                record_at = (day, minute)
                if next_record is None or record_at < next_record:
                    next_record = record_at
            continue
        if not ((570 < minute <= 690) or (780 < minute <= 900)) or minute % 5:
            continue
        prices = [round(p, 4) for p in (o, h, low, c)]
        o, h, low, c = prices
        if not all(math.isfinite(p) and p > 0 for p in prices) or low > min(o, c) or h < max(o, c) or low > h:
            raise DataError("通达信分钟文件含无效价格，请重新下载该股票的分钟数据。")
        # Assign directly to a session bucket; duplicate slots retain the last
        # record, and sorting the buckets below also handles unordered files.
        amount = amount if math.isfinite(amount) and amount >= 0 else None
        buckets.setdefault((date, intervals[minute]), {})[minute] = (o, h, low, c, volume, amount)
    if metadata is not None and next_record is not None:
        day, minute = next_record
        metadata["nextRecordAt"] = dt.datetime.combine(day, dt.time(minute // 60, minute % 60), TZ).isoformat()
    bars, incomplete = [], 0
    for (day, end), points_in_bar in sorted(buckets.items()):
        expected = list(range(end - minutes + 5, end + 1, 5))
        if sorted(points_in_bar) != expected:
            incomplete += 1
            continue
        rows = [points_in_bar[m] for m in expected]
        bars.append([day, f"{end // 60:02}:{end % 60:02}", rows[0][0], max(r[1] for r in rows),
                     min(r[2] for r in rows), rows[-1][3], sum(r[4] for r in rows),
                     sum(r[5] for r in rows) if all(r[5] is not None for r in rows) else None])
    return bars, incomplete


def adjust_bars(bars, factors, adjustment):
    if adjustment == "none" or not bars:
        return [b[:] for b in bars]
    missing = sorted({b[0] for b in bars} - factors.keys())
    if missing:
        raise DataError(f"Tushare 缺少 {missing[0]} 等 {len(missing)} 个交易日的复权因子，不能生成复权行情；可切换不复权查看。")
    anchor = factors[bars[-1][0]] if adjustment == "qfq" else 1
    return [b[:2] + [round(p * factors[b[0]] / anchor, 6) for p in b[2:6]] + b[6:] for b in bars]


class MarketData:
    def __init__(self, home=None, cache_dir=None, *, allow_factor_network=True):
        from chip_costs import ChipCosts
        self.home = Path(home) if home else find_tdx_home()
        self.cache_dir = Path(cache_dir) if cache_dir else CACHE_DIR / "factors"
        self.allow_factor_network = bool(allow_factor_network)
        self.chip_store = ChipCosts(self)
        self._catalog = None
        self._catalog_signature = None
        self._catalog_lock = threading.RLock()
        self._factor_lock = threading.Lock()
        self._factor_locks = {}
        self.network_gate = NetworkGate()
        self._groups = None
        self._groups_signature = None
        self._groups_lock = threading.Lock()

    def catalog(self):
        with self._catalog_lock:
            paths = []
            for exchange in EXCHANGES:
                directory = self.home / "T0002/hq_cache"
                path = directory / f"{exchange}s.tnf"
                if not path.is_file():
                    path = directory / f"{exchange}m.tnf"
                if not path.is_file():
                    raise DataError(f"通达信缺少{EXCHANGES[exchange]}市场股票目录，请先在通达信更新股票列表。")
                paths.append((exchange, path))
            signature = (now().year, tuple((p.stat().st_mtime_ns, p.stat().st_size) for _, p in paths))
            if signature == self._catalog_signature:
                return self._catalog
            stocks = {}
            for exchange, path in paths:
                for row in read_tnf(path, exchange):
                    stocks[row["key"]] = row
            result = sorted(stocks.values(), key=lambda row: row["key"])
            self._catalog = {"stocks": result, "meta": {
                "source": "通达信本地股票目录", "total": len(result), "year": now().year,
                "counts": {key: sum(row["exchange"] == key for row in result) for key in EXCHANGES},
                "catalogUpdatedAt": min(dt.datetime.fromtimestamp(p.stat().st_mtime, TZ).isoformat(timespec="seconds") for _, p in paths),
                "adjustmentSource": "Tushare", "defaultAdjustment": "qfq"}}
            self._catalog_signature = signature
            return self._catalog

    def groups(self):
        from stock_groups import group_paths, load_groups
        with self._catalog_lock:
            catalog = self.catalog()
            catalog_signature = self._catalog_signature
        with self._groups_lock:
            paths = group_paths(self.home)
            path_signatures = []
            for p in paths:
                try:
                    stat = p.stat() if p.is_file() else None
                except FileNotFoundError:
                    stat = None
                path_signatures.append((str(p), stat.st_mtime_ns, stat.st_size) if stat else (str(p), None, None))
            signature = (catalog_signature, path_signatures)
            if signature != self._groups_signature:
                self._groups = load_groups(self.home, catalog["stocks"])
                self._groups_signature = signature
            return self._groups

    def factors(self, code, year, dates, refresh=False, *, as_of=None, fill_missing=False, cache_only=False,
                force=False, missing_only=False):
        cache_file = self.cache_dir / f"{code}-{year}.json"
        # Serialize factor requests and writes, deduplicating concurrent reads.
        with self._factor_lock:
            lock = self._factor_locks.setdefault((code, year), threading.Lock())
        waited = not lock.acquire(blocking=False)
        if waited:
            lock.acquire()
        try:
            clock = local_time(as_of or now())
            offline = not self.allow_factor_network
            if offline:
                force = False
            missing_only = missing_only and not force
            fill_missing = fill_missing or missing_only
            cached = {}
            try:
                cached = json.loads(cache_file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                pass
            if not isinstance(cached, dict):
                cached = {}
            if cached.get("source") != "Tushare" or cached.get("code") != code:
                cached = {}
            raw_factors = cached.get("factors")
            factors = {day: value for day, value in raw_factors.items() if valid_factor(day, value)} if isinstance(raw_factors, dict) else {}
            required_dates = set(dates)
            missing_dates = required_dates - factors.keys()
            if fill_missing and not required_dates:
                return factors, {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                                 "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
            valid = (isinstance(raw_factors, dict) and not missing_dates
                     and (fill_missing or len(factors) == len(raw_factors)))
            if cache_only:
                # Long comparison batches must not backfill or rewrite factors
                # while they are reading the same local snapshots.
                meta = {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                        "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
                if missing_dates:
                    meta["factorMissing"] = sorted(missing_dates)
                return factors, meta
            if offline:
                if valid:
                    return factors, {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                                     "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
                sample = "、".join(sorted(missing_dates)[:3])
                detail = f"（{code} 缺少 {len(missing_dates)} 个交易日：{sample}{'等' if len(missing_dates) > 3 else ''}）" if missing_dates else ""
                raise DataError(f"本地复权因子缓存未覆盖全部行情日期{detail}，请先运行 03-refresh-factors.bat 刷新或切换不复权查看。")
            # Old files used fetchedAt for the evening update. Backfills have
            # their own timestamps and must not consume that daily update.
            evening_stamp = cached.get("eveningFetchedAt", cached.get("fetchedAt"))
            gated = not force and (not updates_allowed(clock) or updated_today(evening_stamp, clock))
            if valid and (missing_only or waited or gated):
                meta = {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                        "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
                if not missing_only and updated_today(cached.get("attemptedAt"), clock) and cached.get("factorWarning"):
                    meta["factorWarning"] = redact(cached["factorWarning"])
                return factors, meta
            backfill = fill_missing and not valid
            if backfill:
                try:
                    failed_at = local_time(dt.datetime.fromisoformat(cached.get("backfillFailedAt")))
                except (TypeError, ValueError):
                    failed_at = None
                if (failed_at is not None and dt.timedelta(0) <= clock - failed_at < BACKFILL_COOLDOWN
                        and not (refresh and not waited)):
                    raise DataError(backfill_error(cached.get("backfillError") or "上次补齐未成功。", failed_at))
            else:
                if not force and not updates_allowed(clock):
                    raise DataError(CACHE_ONLY_ERROR)
                if not force and updated_today(cached.get("attemptedAt"), clock):
                    warning = redact(cached.get("factorWarning") or "今日18:00后已尝试更新复权因子，但缓存未覆盖全部行情日期。")
                    if valid:
                        return factors, {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                                         "factorWarning": warning,
                                         "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
                    raise DataError(warning)
            payload = {key: cached[key] for key in ("fetchedAt", "fetchedDate", "attemptedAt", "factorWarning",
                "baseFetchedAt", "dateFetchedAt",
                "backfillFetchedAt", "backfillFailedAt", "backfillError") if key in cached}
            for key in ("factorWarning", "backfillError"):
                if key in payload:
                    payload[key] = redact(payload[key])
            payload.update(source="Tushare", code=code, factors=factors, eveningFetchedAt=evening_stamp)
            token = os.environ.get("TUSHARE_TOKEN") or os.environ.get("TS_TOKEN")
            failure = None
            if not token:
                failure = "未设置 TUSHARE_TOKEN（或 TS_TOKEN）；配置后重启服务，或切换不复权查看。"
            else:
                try:
                    import tushare as ts
                    # Backfills need only the missing endpoints/range. Required
                    # prior-year closes are already included by each caller.
                    # The separate evening update still refreshes cached history.
                    start_date = min(missing_dates) if backfill else min([f"{year}-01-01", *required_dates, *factors])
                    end_date = min(max(missing_dates), clock.date().isoformat()) if backfill else clock.date().isoformat()
                    if start_date > end_date:
                        raise DataError("所需复权因子日期尚未到期，不能补齐。")
                    client = ts.pro_api(token, timeout=20)
                    downloaded = {}
                    while True:
                        with self.network_gate.request():
                            table = client.adj_factor(
                                ts_code=code, start_date=start_date.replace("-", ""),
                                end_date=end_date.replace("-", ""), fields="ts_code,trade_date,adj_factor")
                        records = table.to_dict("records")
                        page_dates = []
                        for row in records:
                            day, value = str(row["trade_date"]), row["adj_factor"]
                            date = f"{day[:4]}-{day[4:6]}-{day[6:]}"
                            if (row.get("ts_code") != code or not re.fullmatch(r"\d{8}", day)
                                    or not valid_factor(date, value) or not start_date <= date <= end_date
                                    or (date in downloaded and downloaded[date] != value)):
                                raise DataError("Tushare 返回了无效的复权因子。")
                            downloaded[date] = float(value)
                            page_dates.append(date)
                        if len(records) < FACTOR_PAGE_SIZE or min(page_dates) <= start_date:
                            break
                        # A capped response omits older records. Move the upper
                        # bound strictly backwards, independent of response order.
                        end_date = (dt.date.fromisoformat(min(page_dates)) - dt.timedelta(days=1)).isoformat()
                    missing = sorted((missing_dates if backfill else required_dates) - downloaded.keys())
                    if missing:
                        sample = "、".join(missing[:3])
                        raise DataError(f"Tushare 返回的复权因子未覆盖全部行情日期：{code} 缺少 {len(missing)} 个交易日（{sample}"
                                        + ("等" if len(missing) > 3 else "") + "）；可切换不复权查看。")
                    # Filling gaps must not replace already valid cached values.
                    # Evening updates retain their existing replacement behavior.
                    added_days = {day: value for day, value in downloaded.items()
                                  if not backfill or day in missing_dates}
                    prior_factors = bool(factors)
                    factors = {**factors, **added_days}
                    stamp = local_time(as_of or now()).isoformat(timespec="seconds")
                    if backfill and prior_factors:
                        if not isinstance(payload.get("baseFetchedAt"), str) and isinstance(cached.get("fetchedAt"), str):
                            payload["baseFetchedAt"] = cached.get("eveningFetchedAt") or cached["fetchedAt"]
                        date_stamps = dict(payload.get("dateFetchedAt")) if isinstance(payload.get("dateFetchedAt"), dict) else {}
                        for day in added_days:
                            date_stamps[day] = stamp
                        payload["dateFetchedAt"] = date_stamps
                    else:
                        payload.pop("baseFetchedAt", None)
                        payload.pop("dateFetchedAt", None)
                    payload.update(fetchedAt=stamp, fetchedDate=stamp[:10], factors=factors)
                    payload.pop("backfillFailedAt", None)
                    payload.pop("backfillError", None)
                    if backfill:
                        payload["backfillFetchedAt"] = stamp
                    else:
                        payload.update(attemptedAt=stamp, eveningFetchedAt=stamp)
                        payload.pop("factorWarning", None)
                    write_json_cache(cache_file, payload, allow_nan=False)
                    return factors, {"factorFetchedAt": stamp, "factorCache": False,
                                     "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
                except Exception as exc:
                    failure = "Tushare 复权因子获取失败：" + redact(exc)[:240]
            # Failed attempts also survive restarts, avoiding repeated requests.
            warning = failure or "复权因子更新失败。"
            failed_at = local_time(as_of or now())
            if backfill:
                payload.update(backfillFailedAt=failed_at.isoformat(timespec="seconds"), backfillError=warning)
            else:
                payload.update(attemptedAt=failed_at.isoformat(timespec="seconds"), factorWarning=warning)
            write_json_cache(cache_file, payload, allow_nan=False)
            if backfill:
                error = DataError(backfill_error(warning, failed_at))
                error.factorCacheFingerprint = factor_cache_fingerprint(cache_file)
                raise error
            if valid:
                return payload["factors"], {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                                          "factorWarning": warning + " 使用已缓存且覆盖全部行情日期的复权因子。",
                                          "factorCacheFingerprint": factor_cache_fingerprint(cache_file)}
            raise DataError(failure)
        finally:
            lock.release()

    def chip_costs(self, key, year=None, adjustment="qfq", refresh=False, anchor_date=None, source="local", lookback=120):
        as_of = now()
        return self.chip_store.load(key, as_of.year if year is None else year, adjustment, anchor_date, refresh, as_of, source, lookback)

    def daily_returns(self, key, year=None, adjustment="qfq", refresh=False, history_days=None, *, all_history=False):
        from board_indices import parse_daily
        as_of = now()
        year = as_of.year if year is None else year
        if year != as_of.year or adjustment not in ADJUSTMENTS:
            raise DataError("请选择今年的行情及有效复权方式。")
        if all_history and history_days is not None:
            raise DataError("日线收益范围不能同时指定全部历史和交易日数量。")
        stock = next((s for s in self.catalog()["stocks"] if s["key"] == key), None)
        if not stock:
            raise KeyError(key)
        path = self.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{key}.day"
        cutoff = as_of.date() - dt.timedelta(days=as_of.hour < 15)
        try:
            stat = path.stat()
            rows = self._parse_daily_history(path.read_bytes(), cutoff, history_days) if history_days is not None else parse_daily(path.read_bytes(), cutoff, since=None if all_history else dt.date(year, 1, 1))
            after = path.stat()
            if (stat.st_size, stat.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise DataError("个股日线正在更新，请重试。")
        except FileNotFoundError:
            raise DataError("缺少通达信个股日线，请下载日线后重试。") from None
        except DataError as exc:
            raise DataError(str(exc).replace("指数日线", "个股日线").replace("该指数", "该股票")) from None
        if not all_history and history_days is None and rows and rows[-1]["date"] < f"{year}-01-01":
            rows = []
        meta = {"source": "通达信个股日线", "year": year, "adjustment": ADJUSTMENTS[adjustment],
                "cutoff": cutoff.isoformat(), "dataEnd": rows[-1]["date"] if rows else None,
                "localUpdatedAt": dt.datetime.fromtimestamp(stat.st_mtime, TZ).isoformat(timespec="seconds")}
        factors = {}
        if rows and adjustment != "none":
            required = {r["date"] for r in rows}
            factors, details = self.factors(stock["code"], year, required, refresh)
            if any(day not in factors for day in required):
                raise DataError("本地复权因子缓存未覆盖日线收益日期，请先更新复权因子或切换不复权。")
            meta.update(details)
        result = []
        for i, row in enumerate(rows):
            if (not all_history and history_days is None and row["date"] < f"{year}-01-01") or (history_days is not None and i < len(rows) - history_days):
                continue
            prev = rows[i - 1] if i else None
            value = None
            if prev:
                before, after = Fraction(prev["close"]), Fraction(row["close"])
                if adjustment != "none":
                    before *= Fraction(str(factors[prev["date"]]))
                    after *= Fraction(str(factors[row["date"]]))
                value = (after - before) * 100 / before
            result.append({"date": row["date"], "baselineDate": prev["date"] if prev else None,
                           "returnPct": float(value) if value is not None else None,
                           # Exact ratios keep threshold/bucket boundaries independent of display rounding.
                           "returnRatio": [str(value.numerator), str(value.denominator)] if value is not None else None,
                           "reason": None if prev else "缺少前一条有效个股日线收盘"})
        meta["validDays"] = sum(r["returnPct"] is not None for r in result)
        if history_days is not None:
            meta.update(historyDays=history_days, loadedDays=len(result), dataStart=result[0]["date"] if result else None)
        elif all_history:
            meta.update(allHistory=True, loadedDays=len(result), dataStart=result[0]["date"] if result else None)
        return {**stock, "rows": result, "meta": meta}

    @staticmethod
    def _parse_daily_history(blob, cutoff, history_days):
        from board_indices import parse_daily
        if type(history_days) is not int or not 1 <= history_days <= MAX_DAILY_HISTORY:
            raise DataError(f"日线历史范围须为1—{MAX_DAILY_HISTORY}个交易日。")
        if len(blob) % 32:
            raise DataError("个股日线文件正在写入或不完整，请更新通达信日线后重试。")
        packed_dates = np.frombuffer(blob, dtype="<u4")[::8]
        years, months, days = packed_dates // 10000, packed_dates // 100 % 100, packed_dates % 100
        month_lengths = np.asarray([0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])
        leap = (years % 4 == 0) & ((years % 100 != 0) | (years % 400 == 0))
        limits = month_lengths[np.minimum(months, 12)] + ((months == 2) & leap)
        if np.any((years < 1) | (years > 9999) | (months < 1) | (months > 12) | (days < 1) | (days > limits)):
            raise DataError("个股日线文件含无效日期。")
        cutoff_date = cutoff.year * 10000 + cutoff.month * 100 + cutoff.day
        ordered = np.unique(packed_dates[packed_dates <= cutoff_date])
        if not len(ordered):
            return []
        # Parse the requested tail and its preceding record only. Keep the
        # extra record's validation, duplicate ordering and baseline semantics.
        since = ordered[max(0, len(ordered) - history_days - 1)]
        first = ordered[max(0, len(ordered) - history_days - 2)]
        selected = (packed_dates >= first) & (packed_dates <= cutoff_date)
        tail = np.frombuffer(blob, dtype="V32")[selected].tobytes()
        since_date = dt.date(int(since) // 10000, int(since) // 100 % 100, int(since) % 100)
        return parse_daily(tail, cutoff, since=since_date)[-history_days - 1:]

    def _daily_rows(self, stock, as_of, history_days=None, *, all_history=False, since=None, skip_invalid=False):
        from board_indices import parse_daily
        path = self.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
        before = path.stat()
        cutoff = as_of.date() - dt.timedelta(days=as_of.hour < 15)
        try:
            blob = path.read_bytes()
            daily = self._parse_daily_history(blob, cutoff, history_days) if history_days is not None else parse_daily(
                blob, cutoff, since=since if since is not None else None if all_history else dt.date(as_of.year, 1, 1), skip_invalid=skip_invalid)
        except DataError as exc:
            raise DataError(str(exc).replace("指数", "个股")) from None
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("个股日线正在更新，请稍后重试。")
        return daily, path

    def _previous_closes(self, stock, bars, as_of, daily=None):
        """Use the preceding trading day's close, including the year boundary.

        Daily closes take precedence; a complete 15:00 minute candle is usable
        when daily files are unavailable. An unfinished prior day stays unknown.
        """
        closes = {bar[0]: bar[5] for bar in bars if bar[1] == "15:00"}
        dates = {bar[0] for bar in bars}
        prices = {}
        try:
            if daily is None:
                daily, _ = self._daily_rows(stock, as_of)
            prices = {row["date"]: {field: row[field] / 100 for field in ("open", "high", "low")} for row in daily}
            closes.update({row["date"]: row["close"] / 100 for row in daily})
            dates.update(row["date"] for row in daily)
        except (OSError, DataError):
            pass
        previous = None
        result = {}
        bar_dates = {bar[0] for bar in bars}
        for day in sorted(dates):
            if day in bar_dates:
                result[day] = {"date": previous, "close": closes.get(previous),
                               **{field: prices.get(previous, {}).get(field) for field in ("open", "high", "low")}}
            previous = day
        return result

    def _adjust_with_baselines(self, stock, bars, previous_closes, year, adjustment, refresh, *, fill_missing=False, factor_values=None):
        if adjustment == "none":
            return bars, {}
        bar_dates = {bar[0] for bar in bars}
        baseline_dates = {value["date"] for value in previous_closes.values() if value["close"] is not None}
        if fill_missing:
            factors, factor_meta = self.factors(stock["code"], year, bar_dates | baseline_dates, refresh, fill_missing=True)
        else:
            try:
                factors, factor_meta = self.factors(stock["code"], year, bar_dates | baseline_dates, refresh)
            except DataError:
                if not baseline_dates - bar_dates:
                    raise
                factors, factor_meta = self.factors(stock["code"], year, bar_dates, refresh=False)
        # cache_only / offline reads return partial maps; fail with DataError
        # before KeyError on the qfq anchor or baseline scaling.
        missing = sorted(bar_dates - factors.keys())
        if missing:
            raise DataError(f"Tushare 缺少 {missing[0]} 等 {len(missing)} 个交易日的复权因子，不能生成复权行情；可切换不复权查看。")
        anchor = factors[bars[-1][0]] if adjustment == "qfq" else 1
        if factor_values is not None:
            factor_values.update(factors)
        for value in previous_closes.values():
            factor = factors.get(value["date"])
            for field in ("open", "high", "low", "close"):
                value[field] = round(value[field] * factor / anchor, 6) if value[field] is not None and factor is not None else None
        return adjust_bars(bars, factors, adjustment), {**factor_meta, "factorAnchorDate": bars[-1][0]}

    def _signal_context(self, stock, bars, year, adjustment, *, daily=None, factors=None, fill_missing=False):
        """Daily returns around signals; auxiliary failures keep candles usable."""
        if not bars:
            return {"dates": [], "priorFiveReturns": {}, "forwardReturns": {}}
        signal_dates = {bar[0] for bar in bars}
        issue = None
        if daily is None:
            try:
                daily, _ = self._daily_rows(stock, now(), all_history=True)
            except (OSError, DataError) as exc:
                daily = []
                issue = redact(str(exc)) if isinstance(exc, DataError) else "缺少通达信个股日线，无法计算前5日累计涨跌幅。"
        # Six earlier closes are needed: five completed returns plus their baseline.
        start = min(signal_dates)
        first = next((i for i, row in enumerate(daily) if row["date"] >= start), len(daily))
        daily = daily[max(0, first - 6):]
        dates = sorted(signal_dates | {row["date"] for row in daily})
        positions = {day: i for i, day in enumerate(dates)}
        closes = {row["date"]: row["close"] for row in daily}
        pairs = {day: (dates[positions[day] - 6], dates[positions[day] - 1])
                 for day in signal_dates if positions[day] >= 6}
        needed = {date for pair in pairs.values() for date in pair if date in closes}
        # Use the common calendar so a suspended target session stays missing instead of
        # silently moving the endpoint to the stock's next observed close.
        horizons = (1, 3, 5, 10, 20)
        calendar_issue = None
        try:
            from comparison_baseline_stats import calendar_dates
            clock = now()
            cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
            calendar = calendar_dates(self.home / "vipdoc/sh/lday/sh000001.day", cutoff)
        except (OSError, DataError):
            calendar = []
            calendar_issue = "缺少或无法读取共同已收盘交易日历。"
        calendar_positions = {day: i for i, day in enumerate(calendar)}
        forward = {}
        for day in sorted(signal_dates):
            position = calendar_positions.get(day)
            forward[day] = {}
            for days in horizons:
                target = calendar[position + days] if position is not None and position + days < len(calendar) else None
                forward[day][str(days)] = {"days": days, "targetDate": target, "returnPct": None,
                                          "reason": calendar_issue}
                if target is not None:
                    needed.update(date for date in (day, target) if date in closes)
        factors = dict(factors or {})
        factor_issue = None
        if adjustment != "none" and any(not valid_factor(day, factors.get(day)) for day in needed):
            try:
                if fill_missing:
                    fetched, _ = self.factors(stock["code"], year, needed, fill_missing=True)
                else:
                    fetched, _ = self.factors(stock["code"], year, needed)
                factors.update(fetched)
            except (OSError, DataError) as exc:
                factor_issue = redact(str(exc))
        returns = {}
        for day in sorted(signal_dates):
            pair = pairs.get(day)
            reason = issue
            value = None
            if not reason and pair is None:
                reason = "历史样本不足，前5日累计涨跌幅需要此前6个行情日的收盘。"
            elif not reason and any(date not in closes for date in pair):
                reason = "前5日累计涨跌幅所需日线收盘缺失。"
            elif not reason and adjustment != "none" and any(not valid_factor(date, factors.get(date)) for date in pair):
                reason = "前5日累计涨跌幅所需复权因子缺失。" + (factor_issue or "")
            elif not reason:
                before, after = (closes[date] * (factors[date] if adjustment != "none" else 1) for date in pair)
                value = (after / before - 1) * 100
                if not math.isfinite(value):
                    value, reason = None, "前5日累计涨跌幅计算结果无效。"
            returns[day] = {"returnPct": value, "reason": reason}
            for item in forward[day].values():
                target = item["targetDate"]
                reason = issue or item["reason"]
                if not reason and day not in calendar_positions:
                    reason = "信号日期尚未收盘或不在共同交易日历中。"
                elif not reason and target is None:
                    reason = f"后{item['days']}个交易日尚未到期或共同交易日历不足。"
                elif not reason and any(date not in closes for date in (day, target)):
                    reason = "信号当日或目标交易日收盘缺失／停牌，不顺延端点。"
                elif not reason and adjustment != "none" and any(not valid_factor(date, factors.get(date)) for date in (day, target)):
                    reason = "后续区间涨跌幅所需复权因子缺失。" + (factor_issue or "")
                if not reason:
                    before, after = (closes[date] * (factors[date] if adjustment != "none" else 1) for date in (day, target))
                    value = (after / before - 1) * 100
                    if math.isfinite(value):
                        item["returnPct"] = value
                    else:
                        reason = "后续区间涨跌幅计算结果无效。"
                item["reason"] = reason
        return {"dates": dates, "priorFiveReturns": returns, "forwardReturns": forward}

    def _daily_stock(self, stock, year, adjustment, refresh, period, meta, *, fill_missing=False, history_days=480):
        try:
            daily, path = self._daily_rows(stock, now(), history_days=history_days if period == "day" else None,
                                          all_history=period in ("week", "month"))
        except FileNotFoundError:
            return {**stock, "bars": [], "previousCloses": {}, "meta": {**meta, "notice": "通达信尚未下载该股票的日线，请补充下载后刷新行情。"}}
        observed = daily[-history_days:] if period == "day" else daily
        bars = [[row["date"], "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row["volume"], row["amount"]] for row in observed]
        if period == "day":
            meta.update(historyDays=history_days, loadedDays=len(bars), historyNotice=f"已载入最近{len(bars)}个交易日日线" + (f"；本地历史不足{history_days}日" if len(bars) < history_days else ""))
        else:
            meta.update(loadedDays=len(bars), historyNotice=f"已载入本地全部已收盘日线，共{len(bars)}个交易日")
        meta["localUpdatedAt"] = dt.datetime.fromtimestamp(path.stat().st_mtime, TZ).isoformat(timespec="seconds")
        previous_closes = self._previous_closes(stock, bars, now(), daily)
        factor_values = {}
        if bars:
            bars, details = self._adjust_with_baselines(stock, bars, previous_closes, year, adjustment, refresh, fill_missing=fill_missing, factor_values=factor_values)
            meta.update(details)
            meta["dataStart"], meta["dataEnd"] = bars[0][0], bars[-1][0] + " 15:00"
        else:
            meta["notice"] = "本地日线暂无已收盘行情，请补充下载后刷新。"
        daily_bars = bars
        starts = {}
        if period in ("week", "month"):
            grouped = {}
            for bar in bars:
                day = dt.date.fromisoformat(bar[0])
                group = day.isocalendar()[:2] if period == "week" else (day.year, day.month)
                grouped.setdefault(group, []).append(bar)
            bars = []
            for rows in grouped.values():
                end = rows[-1][0]
                starts[end] = rows[0][0]
                bars.append([end, "15:00", rows[0][2], max(row[3] for row in rows), min(row[4] for row in rows), rows[-1][5],
                             sum(row[6] for row in rows), sum(row[7] for row in rows) if all(row[7] is not None for row in rows) else None])
            meta["periodNotice"] = "周/月线汇总已收盘日线，当前周期随每日收盘更新。日背景显示周期末交易日信号，配色使用上一周期对应价格或本周期开盘价。"
        context = self._signal_context(stock, bars, year, adjustment, daily=daily if period != "day" else None,
                                       factors=factor_values, fill_missing=fill_missing)
        return {**stock, "bars": bars, "dailyBars": daily_bars, "periodStarts": starts, "previousCloses": previous_closes,
                "signalContext": context, "meta": meta}

    def stock(self, key, year=None, adjustment="qfq", refresh=False, period="30", *, fill_missing=False, history_days=None):
        year = now().year if year is None else year
        if year != now().year:
            raise DataError("当前仅提供今年的行情。")
        if adjustment not in ADJUSTMENTS:
            raise DataError("复权方式无效。")
        period = str(period)
        if period not in CHART_PERIODS:
            raise DataError("图表周期无效；请选择5、15、30、60、120分钟或日、周、月线。")
        if history_days is not None and (period != "day" or type(history_days) is not int or not 1 <= history_days <= MAX_DAILY_HISTORY):
            raise DataError(f"historyDays仅用于日线，须为1—{MAX_DAILY_HISTORY}的整数。")
        stock = next((s for s in self.catalog()["stocks"] if s["key"] == key), None)
        if not stock:
            raise KeyError(key)
        path = self.home / "vipdoc" / stock["exchange"] / "fzline" / f"{stock['exchange']}{key}.lc5"
        meta = {"source": "通达信本地5分钟数据聚合", "adjustment": ADJUSTMENTS[adjustment],
                "adjustmentSource": "Tushare" if adjustment != "none" else None,
                "volumeUnit": "股", "amountUnit": "元", "year": year, "period": period, "updatedAt": now().isoformat(timespec="seconds")}
        if period in ("day", "week", "month"):
            meta["source"] = "通达信本地日线" if period == "day" else "通达信本地日线聚合"
            return self._daily_stock(stock, year, adjustment, refresh, period, meta, fill_missing=fill_missing, history_days=history_days or 480)
        if not path.is_file():
            return {**stock, "bars": [], "meta": {**meta, "notice": "通达信尚未下载该股票的5分钟数据，请在通达信补充下载后点击刷新行情。"}}
        before = path.stat()
        bars, incomplete = read_minute_bars(path, year, minutes=int(period))
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("分钟文件正在更新，请稍后重试。")
        meta["localUpdatedAt"] = dt.datetime.fromtimestamp(path.stat().st_mtime, TZ).isoformat(timespec="seconds")
        meta["incompleteBars"] = incomplete
        factor_values = {}
        if bars:
            meta["dataStart"], meta["dataEnd"] = bars[0][0], bars[-1][0] + " " + bars[-1][1]
            previous_closes = self._previous_closes(stock, bars, now())
            bars, factor_meta = self._adjust_with_baselines(stock, bars, previous_closes, year, adjustment, refresh, fill_missing=fill_missing, factor_values=factor_values)
            meta.update(factor_meta)
        else:
            meta["notice"] = f"本地分钟文件暂无{year}年的完整{period}分钟K线，请在通达信补充下载。"
        context = self._signal_context(stock, bars, year, adjustment, factors=factor_values, fill_missing=fill_missing)
        return {**stock, "bars": bars, "previousCloses": previous_closes if bars else {}, "signalContext": context, "meta": meta}
