import _bootstrap  # noqa: F401
from pathlib import Path
import struct
import tempfile
import unittest

from stock_groups import load_groups, read_blk, read_block_dat, read_industries


class StockGroupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.stocks = {key: {"key": key, "exchange": exchange} for key, exchange in
                       [("000001", "sz"), ("002407", "sz"), ("600900", "sh"), ("920000", "bj"), ("688001", "sh"), ("301001", "sz")]}

    def write_block(self, path, name="锂电池", codes=None, count=None):
        codes = codes if codes is not None else ["002407", "000001", "002407", "880301"]
        record = bytearray(2813)
        raw = name.encode("gbk")
        record[:len(raw)] = raw
        struct.pack_into("<HH", record, 9, len(codes) if count is None else count, 2)
        for i, code in enumerate(codes):
            record[13 + i * 7:19 + i * 7] = code.encode()
        path.write_bytes(bytearray(384) + struct.pack("<H", 1) + record)

    def test_block_members_are_valid_a_shares_deduplicated_and_capacity_marked(self):
        path = self.root / "block.dat"
        self.write_block(path)
        group = read_block_dat(path, self.stocks)[0]
        self.assertEqual(group["name"], "锂电池")
        self.assertEqual(group["codes"], ["002407", "000001"])
        self.assertFalse(group["limited"])
        self.write_block(path, codes=["002407"] * 400)
        group = read_block_dat(path, self.stocks)[0]
        self.assertEqual(group["codes"], ["002407"])
        self.assertTrue(group["limited"])

    def test_truncated_or_invalid_block_does_not_return_partial_membership(self):
        path = self.root / "block.dat"
        self.write_block(path)
        path.write_bytes(path.read_bytes()[:-1])
        with self.assertRaises(ValueError):
            read_block_dat(path, self.stocks)
        self.write_block(path, count=401)
        with self.assertRaises(ValueError):
            read_block_dat(path, self.stocks)

    def test_watchlist_preserves_order_and_exchange_identity(self):
        path = self.root / "ZXG.blk"
        path.write_text("\ufeff0002407\n1600900\n2920000\n0002407\n1000001\n0000001\n1880301\nnot-a-code\n", encoding="utf-8")
        self.assertEqual(read_blk(path, self.stocks), ["002407", "600900", "920000", "000001"])

    def test_industry_hierarchy_does_not_mix_other_systems_or_markets(self):
        hy, names = self.root / "tdxhy.cfg", self.root / "tdxzs3.cfg"
        hy.write_text("0|002407|T020401|||X120405\n1|600900|T010201|||X620101\n1|000001|T1001|||X120405\n", encoding="gbk")
        names.write_text("化工|881015|12|1|0|X12\n化学制品|881020|12|1|0|X1204\n氟化工|881030|12|1|1|X120405\n电力|881040|12|1|0|X62\n旧化工|880335|2|1|0|T0204\n", encoding="gbk")
        found = {row["id"]: row for row in read_industries(hy, names, self.stocks)}
        for key in ["industry:X12", "industry:X1204", "industry:X120405"]:
            self.assertEqual(found[key]["codes"], ["002407"])
        self.assertEqual(found["industry:X62"]["codes"], ["600900"])
        self.assertIn("000001", found["industry:unknown"]["codes"])
        self.assertNotIn("industry:T0204", found)

    def test_legacy_industry_mapping(self):
        hy, names = self.root / "tdxhy.cfg", self.root / "tdxzs.cfg"
        hy.write_text("0|002407|T020401||\n", encoding="gbk")
        names.write_text("化工|880335|2|1|0|T0204\n化工原料|880336|2|1|1|T020401\n", encoding="gbk")
        found = read_industries(hy, names, self.stocks)
        self.assertEqual(found[0]["codes"], ["002407"])
        self.assertEqual(found[1]["codes"], ["002407"])

    def test_missing_optional_files_keep_listing_boards_and_other_groups(self):
        cache = self.root / "T0002/hq_cache"
        cache.mkdir(parents=True)
        self.write_block(cache / "block_gn.dat")
        data = load_groups(self.root, list(self.stocks.values()))
        self.assertEqual(data["groups"]["concept"][0]["codes"], ["002407", "000001"])
        self.assertIn("lidianchi", data["groups"]["concept"][0]["searchKeys"])
        self.assertIn("ldc", data["groups"]["concept"][0]["searchKeys"])
        from search_utils import matches_pinyin
        self.assertTrue(matches_pinyin(data["groups"]["concept"][0]["searchPinyin"], "lidianchi"))
        self.assertTrue(matches_pinyin(data["groups"]["concept"][0]["searchPinyin"], "gn"))
        boards = {row["name"]: row["codes"] for row in data["groups"]["board"]}
        self.assertEqual(boards["科创板"], ["688001"])
        self.assertEqual(boards["创业板"], ["301001"])
        self.assertEqual(boards["北交所"], ["920000"])
        self.assertIn("industry", data["meta"]["warnings"])
        self.assertIn("favorites", data["meta"]["warnings"])

    def test_custom_blocks_read_registered_files_without_path_traversal(self):
        custom = self.root / "T0002/blocknew"
        custom.mkdir(parents=True)
        blob = bytearray()
        for name, stem in [("关注板块", "FOCUS"), ("非法路径", "../../secret")]:
            record = bytearray(120)
            encoded = name.encode("gbk")
            record[:len(encoded)] = encoded
            record[50:50 + len(stem)] = stem.encode()
            blob.extend(record)
        (custom / "blocknew.cfg").write_bytes(blob)
        (custom / "FOCUS.blk").write_text("0002407\n1600900\n")
        data = load_groups(self.root, list(self.stocks.values()))
        found = [row for row in data["groups"]["board"] if row["section"] == "自定义板块"]
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["name"], "关注板块")
        self.assertEqual(found[0]["codes"], ["002407", "600900"])


if __name__ == "__main__":
    unittest.main()
