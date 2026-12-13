"""Local Chinese name, pinyin and initial matching shared by stock directories."""
from functools import lru_cache
import re
import unicodedata

from pypinyin import Style, lazy_pinyin, pinyin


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


@lru_cache(maxsize=8192)
def _character_readings(character):
    # Transliterate one character at a time: phrase dictionaries choose just one
    # reading even with heteronym=True. Never limit the dictionary's alternatives.
    readings = pinyin(character, style=Style.NORMAL, heteronym=True, errors=list)
    values = (re.sub(r"[^a-z0-9]", "", normalize_search(value))
              for row in readings for value in row)
    return tuple(dict.fromkeys(value for value in values if value))


@lru_cache(maxsize=8192)
def pinyin_search_index(text):
    return tuple(readings for character in unicodedata.normalize("NFKC", text).casefold()
                 if (readings := _character_readings(character)))


def pinyin_search_sources(*texts):
    """JSON searchPinyin: sources -> characters -> all toneless readings."""
    return [[list(readings) for readings in pinyin_search_index(text)] for text in texts]


def without_search_pinyin(record):
    """Keep pre-existing calculation fingerprints and persisted snapshots stable."""
    return {key: value for key, value in record.items() if key != "searchPinyin"}


@lru_cache(maxsize=256)
def _query_masks(query):
    masks = {}
    for index, character in enumerate(query):
        masks[character] = masks.get(character, 0) | (1 << index)
    return masks, 1 << (len(query) - 1)


def matches_pinyin(sources, query):
    """Substring Shift-And over alternative syllables, then over initials.

    Bit n means some valid pronunciation ends with query[:n + 1]. Branches
    merge only at character boundaries, so alternatives cannot splice together.
    Work is linear in the stored readings, not their Cartesian product.
    """
    if not query:
        return True
    if not re.fullmatch(r"[a-z0-9]+", query):
        return False
    masks, complete = _query_masks(query)
    for source in sources:
        for initials in (False, True):
            state = 0
            for readings in source:
                next_state = 0
                for reading in readings:
                    candidate = state
                    for character in reading[:1] if initials else reading:
                        candidate = ((candidate << 1) | 1) & masks.get(character, 0)
                        if candidate & complete:
                            return True
                    next_state |= candidate
                state = next_state
    return False


def matches_stock(stock, query):
    if not query:
        return True
    keys = stock.get("searchKeys") or pinyin_search_keys(stock["name"])
    if any(query in normalize_search(value) for value in (stock["code"], stock["name"], *keys)):
        return True
    sources = stock.get("searchPinyin")
    if sources is None:
        # Stored statistics from before searchPinyin remain searchable as-is.
        sources = (pinyin_search_index(stock["name"]),)
    return matches_pinyin(sources, query)
