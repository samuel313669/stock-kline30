"""Inspect all TDX A shares and warm Tushare factors for selected stocks."""
import argparse
from pathlib import Path
import sys

_BACKEND_DIR = str(Path(__file__).resolve().parents[1] / "backend")
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from market_data import MarketData


def main():
    parser = argparse.ArgumentParser(description="读取通达信目录并缓存 Tushare 复权因子")
    parser.add_argument("codes", nargs="*", default=["002407", "600900"], help="要预加载的股票代码，默认 002407 600900")
    parser.add_argument("--all", action="store_true", help="逐只预加载全部股票（耗时较长，占用 Tushare 配额）")
    parser.add_argument("--refresh", action="store_true", help="重新读取行情；复权因子仍按18:00后每日一次的规则更新")
    args = parser.parse_args()
    provider = MarketData()
    catalog = provider.catalog()
    print("通达信 A 股目录：", catalog["meta"]["total"], catalog["meta"]["counts"])
    codes = [s["key"] for s in catalog["stocks"]] if args.all else args.codes
    failures = 0
    for code in codes:
        try:
            stock = provider.stock(code, refresh=args.refresh)
            print(code, stock["name"], len(stock["bars"]), "根K线", stock["meta"].get("dataEnd", stock["meta"].get("notice")))
        except Exception as exc:
            failures += 1
            print(code, "失败：", str(exc))
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
