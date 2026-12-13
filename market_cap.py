"""Current local total market caps, independent of chart adjustment and cursor."""
from __future__ import annotations

import datetime as dt
import math
import re
import struct
import threading

import numpy as np

from board_indices import parse_daily
from market_data import DataError


def read_total_shares(path):
    """Read TDX base.dbf ZGB (10,000 shares), using its field descriptors."""
    blob = path.read_bytes()
    if len(blob) < 33:
        raise DataError("通达信股本文件不完整。")
    count, header_size, record_size = struct.unpack_from("<IHH", blob, 4)
    if (header_size < 33 or (header_size - 33) % 32 or record_size < 2
            or len(blob) < header_size + count * record_size or blob[header_size - 1] != 13):
        raise DataError("通达信股本文件格式无效或正在更新。")
    fields, offset = {}, 1
    for position in range(32, header_size - 1, 32):
        name = blob[position:position + 11].split(b"\0", 1)[0].decode("ascii", errors="replace")
        size = blob[position + 16]
        if not size or name in fields:
            raise DataError("通达信股本字段格式无效。")
        fields[name] = (offset, offset + size)
        offset += size
    if offset != record_size or not {"SC", "GPDM", "ZGB", "GXRQ"} <= fields.keys():
        raise DataError("通达信股本文件缺少市场、代码、总股本或更新日期字段。")
    result = {}
    for position in range(header_size, header_size + count * record_size, record_size):
        row = blob[position:position + record_size]
        if row[:1] == b"*":
            continue
        def field(name):
            start, end = fields[name]
            return row[start:end].decode("ascii", errors="replace").strip()
        exchange = {"0": "sz", "1": "sh", "2": "bj"}.get(field("SC"))
        code = field("GPDM")
        if not exchange or not re.fullmatch(r"[0-9]{6}", code):
            continue
        try:
            shares = float(field("ZGB")) * 10000
            day = field("GXRQ")
            updated = dt.datetime.strptime(day, "%Y%m%d").date().isoformat() if len(day) == 8 else None
            if not math.isfinite(shares) or shares <= 0 or not updated:
                raise ValueError()
            entry = {"totalShares": shares, "sharesDate": updated, "reason": ""}
        except (ValueError, OverflowError):
            entry = {"reason": "通达信总股本或股本更新日期无效。"}
        key = (exchange, code)
        if key in result and result[key] != entry:
            entry = {"reason": "通达信股本记录存在冲突。"}
        result[key] = entry
    return result


class MarketCaps:
    def __init__(self, home):
        self.home = home
        self._lock = threading.Lock()
        self._shares_signature = None
        self._shares = {}
        self._shares_error = ""
        self._prices = {}

    @staticmethod
    def _signature(path):
        try:
            if not path.is_file():
                return None
            stat = path.stat()
            return stat.st_mtime_ns, stat.st_size
        except FileNotFoundError:
            return None

    def _load_shares(self, refresh):
        path = self.home / "T0002/hq_cache/base.dbf"
        signature = self._signature(path)
        if refresh or signature != self._shares_signature or not signature:
            try:
                if signature is None:
                    raise DataError("缺少通达信本地总股本，请更新通达信财务数据。")
                rows = read_total_shares(path)
                if signature != self._signature(path):
                    raise DataError("通达信股本文件正在更新，请刷新对比。")
                self._shares, self._shares_error = rows, ""
                self._shares_signature = signature
            except (DataError, OSError) as exc:
                self._shares, self._shares_error = {}, str(exc) if isinstance(exc, DataError) else "通达信股本文件读取失败。"
                self._shares_signature = None

    def _price(self, stock, cutoff, refresh):
        path = self.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
        signature = (self._signature(path), cutoff.isoformat())
        cached = self._prices.get(stock["key"])
        if not refresh and cached and cached[0] == signature:
            return cached[1]
        if signature[0] is None:
            raise DataError("缺少本地不复权日线，无法计算总市值。")
        blob = path.read_bytes()
        if len(blob) % 32:
            raise DataError("个股日线正在写入或不完整，无法计算总市值。")
        packed = np.frombuffer(blob, dtype=np.dtype({"names": ["date"], "formats": ["<u4"], "itemsize": 32}))["date"]
        eligible = packed[(packed > 0) & (packed <= int(cutoff.strftime("%Y%m%d")))]
        if not len(eligible):
            raise DataError("没有已收盘的不复权日线，无法计算总市值。")
        # Last duplicate wins, just as in the ordinary daily reader; unrelated
        # old invalid prices do not invalidate the latest usable observation.
        index = int(np.flatnonzero(packed == eligible.max())[-1])
        selected = parse_daily(blob[index * 32:(index + 1) * 32], cutoff)[0]
        if signature[0] != self._signature(path):
            raise DataError("日线文件正在更新，请刷新总市值。")
        result = {"price": selected["close"] / 100, "priceDate": selected["date"]}
        self._prices[stock["key"]] = signature, result
        return result

    def rows(self, stocks, clock, refresh=False):
        cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
        with self._lock:
            self._load_shares(refresh)
            result = []
            for stock in stocks:
                row = {"key": stock["key"], "totalMarketCap": None, "reason": "", "source": "通达信本地总股本 × 最新已收盘不复权收盘价"}
                try:
                    if stock.get("instrumentType") or stock["key"].startswith("index-"):
                        raise DataError("指数不适用总市值配色。")
                    if self._shares_error:
                        raise DataError(self._shares_error)
                    shares = self._shares.get((stock["exchange"], stock["key"]))
                    if not shares:
                        raise DataError("通达信没有该股票的总股本。")
                    if shares["reason"]:
                        raise DataError(shares["reason"])
                    if shares["sharesDate"] > clock.date().isoformat():
                        raise DataError("股本更新日期晚于当前日期，无法计算总市值。")
                    price = self._price(stock, cutoff, refresh)
                    value = shares["totalShares"] * price["price"]
                    if not math.isfinite(value) or value <= 0:
                        raise DataError("总市值计算结果无效。")
                    row.update(shares, **price, totalMarketCap=value)
                except (DataError, OSError, ValueError) as exc:
                    row["reason"] = str(exc) if isinstance(exc, DataError) else "本地市值数据读取失败。"
                result.append(row)
            return result
