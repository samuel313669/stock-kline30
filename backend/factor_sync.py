"""Shared, paced whole-market adjustment-factor reads for a trading date."""
import math
import os
import re
import json
from pathlib import Path
import threading

from market_data import DataError
from factor_policy import CACHE_ONLY_ERROR, local_time, updated_today, updates_allowed
from runtime_support import redact, write_json_cache

_cache_lock = threading.Lock()
_day_locks = {}


def day_cache_signature(day, directory):
    try:
        stat = (Path(directory) / "days" / f"{day}.json").stat()
        return f"{stat.st_size}:{stat.st_mtime_ns}"
    except FileNotFoundError:
        return None


def cached_day_factors(day, directory, clock, fetcher, *, allow_early=False, force=False, cache_only=False,
                       missing_only=False):
    """Share one persisted evening update across statistics consumers."""
    clock = local_time(clock)
    path = Path(directory) / "days" / f"{day}.json"
    with _cache_lock:
        lock = _day_locks.setdefault(os.path.normcase(os.path.abspath(path)), threading.Lock())
    with lock:
        cached = {}
        try:
            cached = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        if not isinstance(cached, dict) or cached.get("source") != "Tushare" or cached.get("date") != day:
            cached = {}
        values = cached.get("factors")
        valid = (isinstance(values, dict) and bool(values) and isinstance(cached.get("fetchedAt"), str)
                 and all(isinstance(code, str) and re.fullmatch(r"[0-9]{6}\.(SH|SZ|BJ)", code)
                         and type(v) in (int, float) and math.isfinite(v) and v > 0 for code, v in values.items()))
        meta = {"factorFetchedAt": cached.get("fetchedAt"), "factorCache": True,
                "signature": day_cache_signature(day, directory)}
        if cache_only and not force:
            if valid:
                return values, meta
            raise DataError(f"本地复权因子缓存缺少交易日 {day}，请先运行 03-refresh-factors.bat 刷新。")
        if not force and valid and (missing_only or not updates_allowed(clock) or updated_today(cached.get("fetchedAt"), clock)):
            return values, meta
        if not (force or missing_only or allow_early or updates_allowed(clock)):
            raise DataError(CACHE_ONLY_ERROR)
        if not (force or missing_only) and updated_today(cached.get("attemptedAt"), clock):
            cached_error = redact(cached.get("error") or "")
            if valid:
                return values, {**meta, "factorWarning": cached_error or "今日18:00后已尝试更新，使用有效因子缓存。"}
            raise DataError(cached_error or "今日18:00后已尝试更新复权因子，请使用有效本地缓存。")
        stamp = clock.isoformat(timespec="seconds")
        payload = {**(cached if valid else {}), "source": "Tushare", "date": day, "attemptedAt": stamp}
        error = None
        try:
            result = fetcher(day)
            if not isinstance(result, dict) or not result:
                raise DataError("Tushare 未返回该交易日的复权因子。")
            if any(not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}\.(SH|SZ|BJ)", code)
                    or type(v) not in (int, float) or not math.isfinite(v) or v <= 0 for code, v in result.items()):
                raise DataError("复权因子返回无效数值。")
            payload.update(fetchedAt=stamp, factors=result)
            payload.pop("error", None)
        except Exception as exc:
            error = payload["error"] = redact(str(exc))[:300]
        write_json_cache(path, payload, allow_nan=False)
        meta["signature"] = day_cache_signature(day, directory)
        if error:
            if valid:
                return values, {**meta, "factorWarning": error}
            raise DataError(error)
        return result, {"factorFetchedAt": stamp, "factorCache": False, "signature": meta["signature"]}


def fetch_day_factors(day, network_gate):
    token = os.environ.get("TUSHARE_TOKEN") or os.environ.get("TS_TOKEN")
    if not token:
        raise DataError("未设置 TUSHARE_TOKEN；复权统计需要有效因子缓存或配置Token。")
    try:
        import tushare as ts
        client = ts.pro_api(token, timeout=20)
        result, offset = {}, 0
        for _ in range(50):
            with network_gate.request():
                records = client.adj_factor(trade_date=day.replace("-", ""), limit=6000, offset=offset,
                                           fields="ts_code,trade_date,adj_factor").to_dict("records")
            if not records:
                return result
            before = len(result)
            for row in records:
                code, trade_date, value = row.get("ts_code"), str(row.get("trade_date")), row.get("adj_factor")
                if (not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}\.(SH|SZ|BJ)", code)
                        or trade_date != day.replace("-", "") or type(value) not in (int, float)
                        or not math.isfinite(value) or value <= 0
                        or (code in result and result[code] != float(value))):
                    raise DataError("Tushare 返回的复权因子格式无效。")
                result[code] = float(value)
            if len(result) == before:
                raise DataError("复权因子分页未推进，请重试同步。")
            offset += len(records)
            if len(records) < 6000:
                return result
        raise DataError("复权因子分页超出预期，请重试同步。")
    except DataError:
        raise
    except Exception as exc:
        raise DataError("Tushare 复权同步失败：" + redact(exc)[:180]) from None
