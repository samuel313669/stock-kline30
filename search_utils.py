"""Local Chinese name, pinyin and initial matching shared by stock directories."""
from functools import lru_cache
import re
import unicodedata

from pypinyin import lazy_pinyin


@lru_cache(maxsize=8192)
def pinyin_search_keys(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    # Keep every digit and Latin letter when constructing initials.
    parts = lazy_pinyin(text, errors=list)
    keys = ("".join(parts), "".join(part[0] for part in parts if part))
    normalized = (re.sub(r"[^a-z0-9]", "", value) for value in keys)
    return tuple(dict.fromkeys(key for key in normalized if key))


def normalize_search(text):
    return re.sub(r"[\s'’\-]+", "", unicodedata.normalize("NFKC", text).casefold().replace("ü", "v"))


def matches_stock(stock, query):
    if not query:
        return True
    keys = stock.get("searchKeys") or pinyin_search_keys(stock["name"])
    return any(query in normalize_search(value) for value in (stock["code"], stock["name"], *keys))
