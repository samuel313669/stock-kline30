"""Local volume-price estimates and optional Tushare daily chip data."""
import datetime as dt
import json
import math
import os
from pathlib import Path
import threading

from market_data import ADJUSTMENTS, DataError, TZ


FIELDS = {"cost5": "cost_5pct", "cost50": "cost_50pct", "cost95": "cost_95pct", "average": "weight_avg"}


def valid_date(value):
    try:
        return isinstance(value, str) and dt.date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def validate_rows(rows):
    if not isinstance(rows, list):
        raise DataError("Tushare 筹码数据格式无效。")
    dates = set()
    for row in rows:
        if not isinstance(row, dict) or not valid_date(row.get("date")) or row["date"] in dates:
            raise DataError("Tushare 筹码日期无效或重复。")
        dates.add(row["date"])
        for field in FIELDS:
            value = row.get(field)
            if field not in row or (value is not None and
                    (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0)):
                raise DataError("Tushare 筹码成本必须是有效正数。")
        quantiles = [row[field] for field in ("cost5", "cost50", "cost95") if row[field] is not None]
        if quantiles != sorted(quantiles):
            raise DataError("Tushare 筹码分位成本顺序无效。")
    return sorted(rows, key=lambda row: row["date"])


class ChipCosts:
    def __init__(self, provider):
        from local_chip_costs import LocalChipCosts
        self.provider = provider
        self.local_store = LocalChipCosts(provider)
        self.cache_dir = Path(provider.cache_dir) / "chip-costs"
        self.lock = threading.Lock()
        self.locks = {}

    def load(self, key, year, adjustment, anchor_date, refresh, as_of, source="local", lookback=120):
        if year != as_of.year or adjustment not in ADJUSTMENTS:
            raise DataError("请选择今年的筹码数据及有效复权方式。")
        if source not in ("local", "tushare") or type(lookback) is not int or lookback not in (20, 60, 120, 240):
            raise DataError("筹码来源或估算窗口无效；窗口可选20、60、120、240个交易日。")
        try:
            if anchor_date is not None and (not valid_date(anchor_date) or anchor_date > as_of.date().isoformat()):
                raise ValueError()
        except (ValueError, TypeError):
            raise DataError("筹码复权锚点日期无效。") from None
        if adjustment == "qfq" and not anchor_date:
            raise DataError("前复权筹码须使用主图的复权锚点日期。")
        stock = next((item for item in self.provider.catalog()["stocks"] if item["key"] == key), None)
        if not stock:
            raise KeyError(key)
        if source == "local":
            return self.local_store.load(stock, year, adjustment, anchor_date, refresh, as_of, lookback)
        start = f"{year}-01-01"
        try:
            daily, _ = self.provider._daily_rows(stock, as_of, history_days=480)
            if daily:
                start = min(start, daily[0]["date"])
        except (OSError, DataError):
            # One prior year also covers the year-boundary reference when daily files are absent.
            start = f"{year - 1}-01-01"
        start = max("2018-01-01", start)
        cutoff = (as_of.date() - dt.timedelta(days=as_of.hour < 15)).isoformat()
        rows, meta = self.raw(stock["code"], year, start, cutoff, refresh, as_of)
        end = min(cutoff, anchor_date or cutoff)
        rows = [dict(row) for row in rows if start <= row["date"] <= end]
        if rows and adjustment != "none":
            dates = {row["date"] for row in rows}
            if adjustment == "qfq":
                dates.add(anchor_date)
            factors, factor_meta = self.provider.factors(stock["code"], year, dates, refresh, as_of=as_of)
            if any(day not in factors for day in dates):
                raise DataError("本地复权因子缓存未覆盖筹码统计日期，请先更新复权因子或切换不复权。")
            anchor = factors[anchor_date] if adjustment == "qfq" else 1
            for row in rows:
                for field in FIELDS:
                    if row[field] is not None:
                        row[field] = round(row[field] * factors[row["date"]] / anchor, 6)
            meta.update(factor_meta)
        return {"key": key, "code": stock["code"], "rows": rows,
                "meta": {**meta, "sourceMode": "tushare", "estimated": False, "year": year, "adjust": adjustment, "anchorDate": anchor_date,
                         "dataEnd": rows[-1]["date"] if rows else None}}

    def raw(self, code, year, start, cutoff, refresh, as_of):
        path = self.cache_dir / f"{code}-{year}.json"
        with self.lock:
            lock = self.locks.setdefault((code, year), threading.Lock())
        waited = not lock.acquire(blocking=False)
        if waited:
            lock.acquire()
        try:
            cached, cached_rows, stamp = {}, None, None
            try:
                cached = json.loads(path.read_text(encoding="utf-8"))
                if (cached.get("version") == 1 and cached.get("code") == code
                        and cached.get("source") == "Tushare cyq_perf" and valid_date(cached.get("startDate"))
                        and cached["startDate"] <= start):
                    cached_rows = validate_rows(cached["rows"])
                    stamp = dt.datetime.fromisoformat(cached["fetchedAt"])
                    if stamp.tzinfo is None or stamp > as_of:
                        cached_rows = None
            except (OSError, ValueError, TypeError, KeyError, AttributeError, DataError):
                cached_rows = None
            fresh = (cached_rows is not None and stamp.astimezone(TZ).date() == as_of.date()
                     and (as_of.hour < 19 or stamp.astimezone(TZ).hour >= 19))
            if fresh and (not refresh or waited):
                return cached_rows, self.metadata(cached, True)
            token = os.environ.get("TUSHARE_TOKEN") or os.environ.get("TS_TOKEN")
            if not token:
                failure = "未设置 TUSHARE_TOKEN（或 TS_TOKEN）；配置后重启服务即可获取筹码数据。"
            else:
                try:
                    import tushare as ts
                    with self.provider.network_gate.request():
                        table = ts.pro_api(token, timeout=20).cyq_perf(
                            ts_code=code, start_date=start.replace("-", ""), end_date=cutoff.replace("-", ""),
                            fields="ts_code,trade_date," + ",".join(FIELDS.values()))
                    rows = []
                    for item in table.to_dict("records"):
                        day = str(item["trade_date"])
                        if item.get("ts_code") != code or len(day) != 8 or not day.isascii() or not day.isdigit():
                            raise DataError("Tushare 筹码股票或日期无效。")
                        date = f"{day[:4]}-{day[4:6]}-{day[6:]}"
                        row = {"date": date}
                        for field, source in FIELDS.items():
                            if source not in item:
                                raise DataError("Tushare 筹码成本字段缺失。")
                            value = item.get(source)
                            if isinstance(value, bool):
                                raise DataError("Tushare 筹码成本必须是有效正数。")
                            # Missing individual values leave a gap, never a synthetic price.
                            row[field] = None if value is None or (isinstance(value, float) and math.isnan(value)) else float(value)
                        rows.append(row)
                    rows = validate_rows(rows)
                    if any(row["date"] < start or row["date"] > cutoff for row in rows):
                        raise DataError("Tushare 筹码数据超出请求的已收盘日期范围。")
                    payload = {"version": 1, "source": "Tushare cyq_perf", "code": code, "startDate": start,
                               "fetchedAt": as_of.isoformat(timespec="seconds"), "rows": rows}
                    self.cache_dir.mkdir(parents=True, exist_ok=True)
                    temporary = path.with_suffix(".tmp")
                    temporary.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding="utf-8")
                    temporary.replace(path)
                    return rows, self.metadata(payload, False)
                except Exception as exc:
                    failure = "Tushare 筹码数据获取失败（请检查接口权限或连接）：" + str(exc).replace(token, "[已隐藏]")[:240]
            if cached_rows is not None:
                return cached_rows, {**self.metadata(cached, True), "warning": failure + " 正在使用已缓存筹码，请核对数据日期。"}
            raise DataError(failure)
        finally:
            lock.release()

    @staticmethod
    def metadata(payload, cached):
        return {"source": "Tushare cyq_perf", "fetchedAt": payload["fetchedAt"], "cache": cached}
