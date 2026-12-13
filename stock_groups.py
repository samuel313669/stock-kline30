"""Read-only Tongdaxin classifications and watchlist import."""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path
import re
import struct
from search_utils import pinyin_search_keys, pinyin_search_sources


def read_block_dat(path, valid_codes):
    blob = path.read_bytes()
    if len(blob) < 386:
        raise ValueError(f"{path.name} 文件不完整")
    count = struct.unpack_from("<H", blob, 384)[0]
    if len(blob) < 386 + count * 2813:
        raise ValueError(f"{path.name} 分类记录不完整")
    groups = []
    for index in range(count):
        offset = 386 + index * 2813
        name = blob[offset:offset + 9].split(b"\0", 1)[0].decode("gbk", errors="replace").strip()
        size = struct.unpack_from("<H", blob, offset + 9)[0]
        if size > 400:
            raise ValueError(f"{path.name} 成份数量超出文件容量")
        codes = []
        for i in range(size):
            code = blob[offset + 13 + i * 7:offset + 19 + i * 7].decode("ascii", errors="ignore")
            if code in valid_codes and code not in codes:
                codes.append(code)
        if name:
            groups.append({"name": name, "codes": codes, "limited": size == 400})
    return groups


def read_blk(path, stocks):
    """Market-prefixed codes; keep TDX order, exclude indices and other securities."""
    blob = path.read_bytes()
    try:
        text = blob.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = blob.decode("gbk")
    codes = []
    markets = {"0": "sz", "1": "sh", "2": "bj"}
    for line in text.splitlines():
        line = line.strip()
        if not re.fullmatch(r"[012]?\d{6}", line):
            continue
        code = line[-6:]
        if code not in stocks or code in codes:
            continue
        if len(line) == 7 and markets[line[0]] != stocks[code]["exchange"]:
            continue
        codes.append(code)
    return codes


def read_industries(hy_path, names_path, stocks):
    assignments = [line.strip().split("|") for line in hy_path.read_text(encoding="gbk", errors="replace").splitlines()]
    definitions = [line.strip().split("|") for line in names_path.read_text(encoding="gbk", errors="replace").splitlines()]
    modern = any(len(r) >= 6 and r[2] == "12" and r[5].startswith("X") for r in definitions)
    modern = modern and any(len(r) >= 6 and r[5].startswith("X") for r in assignments)
    kind, column, prefix = ("12", 5, "X") if modern else ("2", 2, "T")
    names = {r[5]: r[0] for r in definitions if len(r) >= 6 and r[2] == kind and re.fullmatch(prefix + r"\d+", r[5])}
    if not names:
        raise ValueError("通达信行业名称映射为空")
    members = defaultdict(set)
    classified = set()
    markets = {"0": "sz", "1": "sh", "2": "bj"}
    for row in assignments:
        if len(row) <= column or row[1] not in stocks or markets.get(row[0]) != stocks[row[1]]["exchange"]:
            continue
        code, industry = row[1], row[column]
        for end in range(2, len(industry) + 1):
            parent = industry[:end]
            if parent in names:
                members[parent].add(code)
                classified.add(code)
    groups = [{"id": "industry:" + key, "name": name, "codes": sorted(members[key]),
               "section": "行业大类" if len(key) <= 3 else "行业" if len(key) <= 5 else "细分行业"}
              for key, name in names.items() if members[key]]
    missing = set(stocks) - classified
    if missing:
        groups.append({"id": "industry:unknown", "name": "未分类", "codes": sorted(missing), "section": "未分类"})
    return groups


def group_paths(home):
    cache, custom = home / "T0002/hq_cache", home / "T0002/blocknew"
    paths = [cache / name for name in ("tdxhy.cfg", "tdxzs3.cfg", "tdxzs.cfg", "block_gn.dat", "block_fg.dat", "block_zs.dat")]
    return paths + [custom / "blocknew.cfg", custom / "ZXG.blk"] + sorted(custom.glob("*.blk"))


def resolve_standard_industry(groups, key):
    """Prefer the standard industry level, then the deepest available fallback."""
    matches = [group for group in groups if key in group.get("codes", ())
               and group["id"] != "industry:unknown" and group["name"] != "未分类"]
    return min(matches, key=lambda group: ({"行业": 0, "细分行业": 1}.get(group.get("section"), 2),
                                          -len(group["id"]), group["id"]), default=None)


def load_groups(home, stock_rows):
    stocks = {row["key"]: row for row in stock_rows}
    cache, custom = home / "T0002/hq_cache", home / "T0002/blocknew"
    groups = {"industry": [], "concept": [], "board": [], "style": []}
    warnings = {}

    def attempt(category, operation):
        try:
            return operation()
        except (OSError, ValueError, UnicodeError) as exc:
            detail = Path(exc.filename).name if isinstance(exc, OSError) and exc.filename else str(exc)
            warnings.setdefault(category, []).append("本地分类读取失败：" + detail)
            return []

    names_path = cache / "tdxzs3.cfg"
    if not names_path.is_file():
        names_path = cache / "tdxzs.cfg"
    groups["industry"] = attempt("industry", lambda: read_industries(cache / "tdxhy.cfg", names_path, stocks))

    for category, filename, section in [("concept", "block_gn.dat", "概念"), ("style", "block_fg.dat", "风格"), ("board", "block_zs.dat", "指数成份")]:
        rows = attempt(category, lambda: read_block_dat(cache / filename, stocks))
        for row in rows:
            if category == "board" and not row["codes"]:
                continue  # Index-only baskets are not A-share membership groups.
            groups[category].append({**row, "id": category + ":" + filename + ":" + row["name"], "section": section})

    boards = [("sh-main", "沪市主板", lambda s: s["exchange"] == "sh" and s["key"].startswith("60")),
              ("sz-main", "深市主板", lambda s: s["exchange"] == "sz" and s["key"].startswith("00")),
              ("star", "科创板", lambda s: s["exchange"] == "sh" and s["key"].startswith("68")),
              ("chinext", "创业板", lambda s: s["exchange"] == "sz" and s["key"].startswith("30")),
              ("beijing", "北交所", lambda s: s["exchange"] == "bj")]
    groups["board"][:0] = [{"id": "board:" + key, "name": name, "section": "上市板块",
                            "codes": [s["key"] for s in stock_rows if matches(s)]} for key, name, matches in boards]

    def custom_groups():
        path = custom / "blocknew.cfg"
        if not path.is_file():
            return []
        blob = path.read_bytes()
        if len(blob) % 120:
            raise ValueError("blocknew.cfg 文件不完整")
        result = []
        for offset in range(0, len(blob), 120):
            name = blob[offset:offset + 50].split(b"\0", 1)[0].decode("gbk").strip()
            stem = blob[offset + 50:offset + 120].split(b"\0", 1)[0].decode("gbk").strip()
            if not name or not re.fullmatch(r"[\w -]{1,64}", stem):
                continue
            codes = attempt("board", lambda: read_blk(custom / (stem + ".blk"), stocks))
            result.append({"id": "board:custom:" + stem, "name": name, "codes": codes, "section": "自定义板块"})
        return result

    groups["board"].extend(attempt("board", custom_groups))
    watchlist = attempt("favorites", lambda: read_blk(custom / "ZXG.blk", stocks))
    for category, rows in groups.items():
        # Keep the meaningful source order (industry hierarchy, listing boards first).
        for row in rows:
            row["count"] = len(row["codes"])
            row["searchPinyin"] = pinyin_search_sources(row["name"], row["section"])
            row["searchKeys"] = list(dict.fromkeys(key for text in (row["name"], row["section"])
                                                  for key in pinyin_search_keys(text)))
    return {"groups": groups, "watchlist": watchlist, "meta": {"source": "通达信本地分类", "warnings": warnings}}
