"""Shared, paced whole-market adjustment-factor reads for a trading date."""
import math
import os
import re

from market_data import DataError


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
                        or not math.isfinite(value) or value <= 0):
                    raise DataError("Tushare 返回的复权因子格式无效。")
                result[code] = float(value)
            if len(result) == before:
                raise DataError("复权因子分页未推进，请重试同步。")
            offset += len(records)
            if len(records) < 6000:
                return result
        raise DataError("复权因子分页超出预期，请重试同步。")
    except Exception as exc:
        raise DataError("Tushare 复权同步失败：" + str(exc).replace(token, "[已隐藏]")[:180]) from None
