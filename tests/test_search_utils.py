import _bootstrap  # noqa: F401
import itertools
import json
from pathlib import Path
import unittest

from search_utils import (matches_pinyin, matches_stock, normalize_search,
                          pinyin_search_index, pinyin_search_keys, pinyin_search_sources)


def expanded(sources):
    return ["".join(reading[:1] if initials else reading for reading in combination)
            for source in sources for combination in itertools.product(*source)
            for initials in (False, True)]


class SearchTests(unittest.TestCase):
    def test_shared_branching_fixtures_against_enumerated_combinations(self):
        fixtures = json.loads(Path(__file__).with_name("search-pinyin-fixtures.json").read_text(encoding="utf-8"))
        for fixture in fixtures:
            sources = fixture["sources"]
            values = expanded(sources)
            queries = {value[start:end] for value in values for start in range(len(value))
                       for end in range(start + 1, len(value) + 1)}
            queries.update(fixture["no"])
            for query in queries:
                self.assertEqual(matches_pinyin(sources, query), any(query in value for value in values),
                                 (fixture["name"], query))
            for query in fixture["yes"]:
                self.assertTrue(matches_pinyin(sources, query), (fixture["name"], query))
            for query in fixture["no"]:
                self.assertFalse(matches_pinyin(sources, query), (fixture["name"], query))

    def test_dictionary_combinations_normalization_and_legacy_records(self):
        cases = {
            "长鑫科技": ["cxkj", "zxkj", "changxinkeji", "zhangxinkeji", "ＣＸＫＪ", "chang xin’ke-ji"],
            "重庆银行": ["cqyh", "zqyx", "chongqingyinhang", "zhongqingyinxing"],
            "长安汽车": ["caqc", "zaqc", "changanqiche", "zhanganqiche"],
            "银行": ["yh", "yx", "yinhang", "yinxing"],
            "科创50": ["kc50", "kechuang50", "ＫＣ５０"],
            "军工ETF": ["jgetf", "jungongetf", "JGＥＴＦ"],
            "*ＳＴ长安": ["stca", "stza", "stchangan"],
        }
        for name, queries in cases.items():
            for with_index in (False, True):
                stock = {"code": "000001.SZ", "name": name, "searchKeys": list(pinyin_search_keys(name))}
                if with_index:
                    stock["searchPinyin"] = pinyin_search_sources(name)
                for query in queries:
                    self.assertTrue(matches_stock(stock, normalize_search(query)), (name, query, with_index))
                self.assertFalse(matches_stock(stock, "nomatch"))
        for name in ("长鑫科技", "重庆银行", "长安汽车", "银行"):
            sources = pinyin_search_sources(name)
            for value in expanded(sources):
                self.assertTrue(matches_pinyin(sources, value), (name, value))
        self.assertEqual(pinyin_search_keys("重庆银行"), ("chongqingyinhang", "cqyh"))
        self.assertEqual(pinyin_search_index("Ａ５-０ EＴＦ"), (("a",), ("5",), ("0",), ("e",), ("t",), ("f",)))

    def test_long_names_have_no_combination_limit_or_cross_reading_splicing(self):
        sources = pinyin_search_sources("长" * 128)
        self.assertTrue(matches_pinyin(sources, "chang" * 128))
        self.assertTrue(matches_pinyin(sources, "zhangchang" * 64))
        self.assertTrue(matches_pinyin(sources, "cz" * 64))
        self.assertFalse(matches_pinyin(sources, "chang" * 127 + "zz"))
        self.assertFalse(matches_pinyin(pinyin_search_sources("长"), "changzhang"))
        self.assertFalse(matches_pinyin([[["a" + str(i) for i in range(40)]]], "a0a39"))
        self.assertTrue(matches_pinyin([[["a" + str(i) for i in range(40)]]], "a39"))


if __name__ == "__main__":
    unittest.main()
