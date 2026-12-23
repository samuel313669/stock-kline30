"""Refresh persisted Tushare factors without starting the web service."""
import argparse
import datetime as dt
import json
from pathlib import Path
import re
import sys

_BACKEND_DIR = str(Path(__file__).resolve().parents[1] / "backend")
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from factor_policy import local_time
from factor_sync import cached_day_factors, fetch_day_factors
from market_data import DataError, MarketData, now, read_minute_bars
from paths import CACHE_DIR
from runtime_support import redact

STOCK_CACHE = re.compile(r"([0-9]{6}\.(?:SH|SZ|BJ))-([0-9]{4})\.json")


def parse_day(value):
    try:
        day = dt.date.fromisoformat(value)
        if day.isoformat() == value:
            return value
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("交易日须为 YYYY-MM-DD。")


def cached_targets(directory, clock):
    stocks, days = set(), set()
    for path in Path(directory).glob("*.json"):
        match = STOCK_CACHE.fullmatch(path.name)
        if match and 1 <= int(match[2]) <= clock.year:
            stocks.add((match[1], int(match[2])))
            # Carry cached stocks into the new year without dropping old files.
            stocks.add((match[1], clock.year))
    for path in (Path(directory) / "days").glob("*.json"):
        try:
            day = parse_day(path.stem)
        except argparse.ArgumentTypeError:
            continue
        if day <= clock.date().isoformat():
            days.add(day)
    return stocks, days


def select_stocks(catalog, codes):
    available = {stock["key"]: stock["code"] for stock in catalog["stocks"]}
    selected = set()
    for value in codes:
        code = value.upper()
        key = code.split(".")[0]
        if key not in available or code not in (key, available[key]):
            raise DataError(f"通达信 A 股目录中未找到股票：{value}")
        selected.add(available[key])
    return selected


def _daily_dates(provider, code, year, clock, *, all_history=True):
    key, exchange = code.split(".")
    stock = {"key": key, "code": code, "exchange": exchange.lower()}
    daily_path = provider.home / "vipdoc" / exchange.lower() / "lday" / f"{exchange.lower()}{key}.day"
    if not daily_path.is_file():
        return set()
    daily, _ = provider._daily_rows(stock, clock, all_history=True, skip_invalid=True)
    if all_history:
        return {row["date"] for row in daily}
    recent = daily[-480:]
    year_start = f"{year}-01-01"
    year_rows = [row for row in daily if row["date"] >= year_start]
    prior = [row for row in daily if row["date"] < year_start]
    selected = {row["date"] for row in recent} | {row["date"] for row in year_rows}
    if prior:
        selected.add(prior[-1]["date"])
    return selected


def required_dates(provider, code, year, clock, *, all_history=True):
    """Keep cached history and cover daily charts, baselines and all minutes."""
    dates = set()
    path = provider.cache_dir / f"{code}-{year}.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        payload = {}
    if (isinstance(payload, dict) and payload.get("source") == "Tushare"
            and payload.get("code") == code and isinstance(payload.get("factors"), dict)):
        for value in payload["factors"]:
            try:
                day = parse_day(value)
            except argparse.ArgumentTypeError:
                continue
            if day <= clock.date().isoformat():
                dates.add(day)
    if year != clock.year:
        return dates
    dates.update(_daily_dates(provider, code, year, clock, all_history=all_history))
    key, exchange = code.split(".")
    minute_path = provider.home / "vipdoc" / exchange.lower() / "fzline" / f"{exchange.lower()}{key}.lc5"
    if minute_path.is_file():
        before = minute_path.stat()
        bars, _ = read_minute_bars(minute_path, year, clock, minutes=5)
        after = minute_path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("分钟文件正在更新，请稍后重试。")
        dates.update(bar[0] for bar in bars)
    return dates


def refresh_targets(provider, stocks, days, clock, emit=print, *, force=False):
    counts = {key: 0 for key in ("updated", "cached", "warnings", "failed", "skipped")}
    total = len(stocks) + len(days)

    def report(index, label, values, meta):
        if not values:
            raise DataError("复权因子缓存为空，无法确认更新成功。")
        if meta.get("factorWarning"):
            counts["warnings"] += 1
            status = "更新未完成，保留有效旧缓存：" + meta["factorWarning"]
        elif meta.get("factorCache"):
            counts["cached"] += 1
            status = "复用已有缓存"
        else:
            counts["updated"] += 1
            status = "已更新"
        emit(redact(f"[{index}/{total}] {label} {status}（{len(values)}条因子）"))

    for index, (code, year) in enumerate(sorted(stocks), 1):
        label = f"{code}-{year}"
        try:
            dates = required_dates(provider, code, year, clock)
            if not dates:
                counts["skipped"] += 1
                emit(f"[{index}/{total}] {label} 跳过：无有效缓存日期或已完成的本地行情。")
                continue
            try:
                values, meta = provider.factors(code, year, dates, refresh=True, as_of=clock,
                                                force=force, missing_only=not force)
            except DataError as exc:
                recent = required_dates(provider, code, year, clock, all_history=False)
                if "未覆盖" not in str(exc) or not recent or not (recent < dates):
                    raise
                values, meta = provider.factors(code, year, recent, refresh=True, as_of=clock,
                                                force=force, missing_only=not force)
                note = "早期历史部分日期 Tushare 无复权因子，已保留并更新近480日及当年所需因子。"
                meta = {**meta, "factorWarning": (meta["factorWarning"] + " " + note) if meta.get("factorWarning") else note}
            report(index, label, values, meta)
        except Exception as exc:
            counts["failed"] += 1
            emit(redact(f"[{index}/{total}] {label} 失败：{exc}"))
    for index, day in enumerate(sorted(days), len(stocks) + 1):
        try:
            def fetch(value):
                result = fetch_day_factors(value, provider.network_gate)
                if not result:
                    raise DataError("Tushare 未返回该交易日的复权因子。")
                return result
            values, meta = cached_day_factors(day, provider.cache_dir, clock, fetch,
                                              force=force, missing_only=not force)
            report(index, f"交易日 {day}", values, meta)
        except Exception as exc:
            counts["failed"] += 1
            emit(redact(f"[{index}/{total}] 交易日 {day} 失败：{exc}"))
    emit("完成：更新 {updated}，复用 {cached}，警告 {warnings}，失败 {failed}，跳过 {skipped}。".format(**counts))
    return counts


def main(argv=None):
    parser = argparse.ArgumentParser(description="增量更新本地复权因子缓存（不受18:00与每日一次限制）")
    parser.add_argument("codes", nargs="*", help="股票代码，如 000001 或 600900.SH；默认刷新已有缓存")
    parser.add_argument("--all", action="store_true", help="预缓存通达信目录中的全部 A 股，并刷新已有交易日缓存")
    parser.add_argument("--days", nargs="+", type=parse_day, help="刷新指定交易日的全市场因子快照")
    parser.add_argument("--force", action="store_true", help="重新下载所选范围，更新已有因子与快照")
    parser.add_argument("--cache-dir", type=Path, default=CACHE_DIR / "factors", help="因子缓存目录")
    parser.add_argument("--dry-run", action="store_true", help="仅列出刷新对象，不联网、不写入缓存")
    args = parser.parse_args(argv)
    clock = local_time(now())
    if args.all and args.codes:
        parser.error("--all 不能与指定股票代码同时使用。")
    if args.days and any(day > clock.date().isoformat() for day in args.days):
        parser.error("交易日不能晚于当前北京时间日期。")
    try:
        stocks, days = cached_targets(args.cache_dir, clock)
        provider = None
        if args.codes or args.all:
            provider = MarketData(cache_dir=args.cache_dir)
            catalog = provider.catalog()
            selected = {stock["code"] for stock in catalog["stocks"]} if args.all else select_stocks(catalog, args.codes)
            stocks = {(code, clock.year) for code in selected}
            if not args.all:
                days = set()
        elif args.days:
            stocks, days = set(), set()
        extend_days = bool(days) and not args.force
        home = None
        if provider is not None:
            home = provider.home
        elif extend_days or (not args.dry_run and (stocks or days or args.days)):
            from market_data import find_tdx_home
            try:
                home = find_tdx_home()
            except DataError:
                pass
        calendar_failed = False
        if extend_days and home is not None:
            calendar_path = home / "vipdoc/sh/lday/sh000001.day"
            if calendar_path.is_file():
                from comparison_baseline_stats import calendar_dates
                cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
                first_day = min(days)
                try:
                    days.update(day for day in calendar_dates(calendar_path, cutoff) if day >= first_day)
                except (OSError, DataError) as exc:
                    print(redact(f"无法读取本地交易日历，继续处理已选缓存：{exc}"), flush=True)
                    calendar_failed = True
        if args.days:
            days.update(args.days)
        print(f"缓存目录：{args.cache_dir.resolve()}\n刷新对象：{len(stocks)}份个股/年份缓存，{len(days)}份交易日快照。", flush=True)
        if not stocks and not days:
            print("没有需要刷新的缓存；可指定股票代码、--all 或 --days 首次创建缓存。")
            return 0
        if args.dry_run:
            for code, year in sorted(stocks):
                print(f"个股 {code}-{year}")
            for day in sorted(days):
                print(f"交易日 {day}")
            return int(calendar_failed)
        if provider is None:
            provider = MarketData(home=home or args.cache_dir, cache_dir=args.cache_dir)
        counts = refresh_targets(provider, stocks, days, clock, emit=lambda value: print(value, flush=True),
                                 force=args.force)
        return int(bool(calendar_failed or counts["failed"] or counts["warnings"]))
    except Exception as exc:
        print(redact(f"刷新失败：{exc}"), flush=True)
        return 1
    except KeyboardInterrupt:
        print("刷新已中断；已完成的缓存已保留。", flush=True)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
