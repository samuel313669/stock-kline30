"""Causal volume-weighted typical-price distribution; no holdings inference."""
from collections import deque
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import threading

from market_data import DataError, TZ

FIELDS = ("cost5", "cost50", "cost95", "average")


def estimate_costs(daily, lookback):
    """Each observed daily typical price is weighted by its actual volume.

    Require a full window. Quantiles use the first price whose cumulative
    volume reaches the percentile; no interpolation or invented turnover.
    """
    window = deque(maxlen=lookback)
    result = []
    for row in daily:
        price = (row["high"] + row["low"] + row["close"]) / 3
        volume = row["volume"]
        if not math.isfinite(price) or price <= 0 or not math.isfinite(volume) or volume < 0:
            raise DataError("本地筹码估算含无效价格或成交量。")
        window.append((price, volume))
        total = math.fsum(volume for _, volume in window)
        values = dict.fromkeys(FIELDS)
        if len(window) == lookback and total > 0:
            ordered = sorted((price, volume) for price, volume in window if volume > 0)
            cumulative, index = 0, 0
            for price, volume in ordered:
                cumulative += volume
                while index < 3 and cumulative >= total * (.05, .5, .95)[index]:
                    values[FIELDS[index]] = round(price, 6)
                    index += 1
            values["average"] = round(math.fsum(price * volume for price, volume in window) / total, 6)
        result.append({"date": row["date"], **values})
    return result


class LocalChipCosts:
    def __init__(self, provider):
        self.provider = provider
        self.cache_dir = Path(provider.cache_dir) / "chip-costs" / "local"
        self.lock = threading.Lock()
        self.locks = {}

    def load(self, stock, year, adjustment, anchor_date, refresh, as_of, lookback):
        identity = (stock["code"], year, adjustment, lookback)
        with self.lock:
            lock = self.locks.setdefault(identity, threading.Lock())
        with lock:
            try:
                path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
                before = path.stat()
                history_as_of = min(as_of, dt.datetime.combine(dt.date.fromisoformat(anchor_date), dt.time(15), TZ)) if anchor_date else as_of
                daily, path = self.provider._daily_rows(stock, history_as_of, history_days=480 + lookback)
            except FileNotFoundError:
                raise DataError("本地筹码估算需要通达信个股日线，请下载日线后重试。") from None
            cutoff = (as_of.date() - dt.timedelta(days=as_of.hour < 15)).isoformat()
            end = min(cutoff, anchor_date or cutoff)
            daily = [dict(row) for row in daily if row["date"] <= end]
            # Model every price in the chart's adjustment coordinate system.
            # Scaling a raw rolling cost after mixing ex-right prices is invalid.
            factor_meta, factors = {}, {}
            if daily and adjustment != "none":
                dates = {row["date"] for row in daily}
                if adjustment == "qfq":
                    dates.add(anchor_date)
                factors, factor_meta = self.provider.factors(stock["code"], year, dates, refresh)
                missing = dates - factors.keys()
                if missing or any(not math.isfinite(factors[date]) or factors[date] <= 0 for date in dates):
                    raise DataError("本地筹码估算的复权因子未覆盖全部历史日期，不能混用未复权价格。")
                anchor = factors[anchor_date] if adjustment == "qfq" else 1
                for row in daily:
                    for field in ("open", "high", "low", "close"):
                        row[field] = row[field] / 100 * factors[row["date"]] / anchor
            else:
                for row in daily:
                    for field in ("open", "high", "low", "close"):
                        row[field] /= 100
            factor_digest = hashlib.sha256(json.dumps(factors, sort_keys=True).encode()).hexdigest()
            signature = [before.st_size, before.st_mtime_ns, end, anchor_date, factor_digest]
            cache_path = self.cache_dir / f"{stock['code']}-{year}-{adjustment}-{lookback}.json"
            cached, rows = False, None
            if not refresh:
                try:
                    payload = json.loads(cache_path.read_text(encoding="utf-8"))
                    if payload.get("version") == 1 and payload.get("signature") == signature:
                        from chip_costs import validate_rows
                        rows = validate_rows(payload["rows"])
                        expected_dates = [row["date"] for row in daily[-480:]]
                        if [row["date"] for row in rows] != expected_dates:
                            rows = None
                        else:
                            cached = True
                except (OSError, ValueError, TypeError, KeyError, DataError):
                    rows = None
            after = path.stat()
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise DataError("个股日线正在更新，请稍后重试本地筹码估算。")
            if rows is None:
                rows = estimate_costs(daily, lookback)[-480:]
                after = path.stat()
                if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                    raise DataError("个股日线正在更新，请稍后重试本地筹码估算。")
                payload = {"version": 1, "signature": signature, "rows": rows}
                self.cache_dir.mkdir(parents=True, exist_ok=True)
                temporary = cache_path.with_suffix(".tmp")
                temporary.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding="utf-8")
                temporary.replace(cache_path)
            available = sum(row["cost50"] is not None for row in rows)
            notice = "" if available else f"历史样本不足{lookback}个交易日或窗口成交量为零，估算成本留空。"
            return {"key": stock["key"], "code": stock["code"], "rows": rows, "meta": {
                "source": "通达信本地成交量分布估算", "sourceMode": "local", "estimated": True,
                "method": "volume-weighted-typical-price", "lookback": lookback,
                "historyStart": daily[0]["date"] if daily else None,
                "year": year, "adjust": adjustment, "anchorDate": anchor_date,
                "dataEnd": rows[-1]["date"] if rows else None, "validDays": available,
                "fetchedAt": as_of.isoformat(timespec="seconds"), "cache": cached,
                "localUpdatedAt": dt.datetime.fromtimestamp(before.st_mtime, TZ).isoformat(timespec="seconds"),
                "notice": notice, **factor_meta}}
