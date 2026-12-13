import _bootstrap  # noqa: F401
import datetime as dt
from fractions import Fraction
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

from board_indices import BoardIndices, parse_daily, split_dates, thresholds_from, pinyin_search_keys
from market_data import DataError, TZ


def daily(day, close=10000, high=None, low=None, opening=None, amount=1000.):
    opening = close if opening is None else opening
    return struct.pack("<IIIIIfII", int(day.replace("-", "")), opening,
                       high if high is not None else max(opening, close) + 100,
                       low if low is not None else min(opening, close) - 100, close, amount, 100, 0)


class SegmentationTests(unittest.TestCase):
    def setUp(self):
        self.calendar = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"]
        self.blob = (daily("2025-12-31") + daily("2026-01-05", 10300) + daily("2026-01-06", 10900)
                     + daily("2026-01-07", 10400, high=11000, low=10000) + daily("2026-01-08", 10400))
        self.rows = parse_daily(self.blob, dt.date(2026, 9, 26))

    def split(self, thresholds=None, rows=None, calendar=None, start="2026-01-05", end="2026-01-08"):
        return split_dates(self.rows if rows is None else rows, calendar or self.calendar, start, end,
                           thresholds_from({} if thresholds is None else {"thresholds": thresholds}))

    def test_exact_boundary_or_combination_consecutive_and_tail(self):
        result = self.split()
        self.assertEqual([(s["start"], s["end"]) for s in result["segments"]],
                         [("2026-01-05", "2026-01-06"), ("2026-01-07", "2026-01-07"), ("2026-01-08", "2026-01-08")])
        self.assertEqual(result["segments"][0]["reasons"], ["up"])
        self.assertEqual(result["segments"][1]["reasons"], ["down", "amplitude"])
        self.assertEqual(result["segments"][2]["reasons"], [])
        self.assertEqual(result["issues"], [])
        self.assertAlmostEqual(result["segments"][0]["change"], (10900 - 10300) / 10300 * 100)
        self.assertEqual(sum(s["tradingDays"] for s in result["segments"]), 4)

    def test_decimal_equality_never_uses_float_subtraction(self):
        rows = parse_daily(daily("2025-12-31", 10000) + daily("2026-01-05", 10303), dt.date(2026, 1, 5))
        result = self.split({"up": 3.03}, rows=rows)
        self.assertIsNone(result["segments"][0]["triggerDate"])
        self.assertEqual(self.split({"up": 3.029}, rows=rows)["segments"][0]["triggerDate"], "2026-01-05")
        rows = parse_daily(daily("2025-12-31", 10000) + daily("2026-01-05", 10000, high=10303, low=10000), dt.date(2026, 1, 5))
        self.assertIsNone(self.split({"amplitude": 3.03}, rows=rows)["segments"][0]["triggerDate"])

    def test_daily_not_cumulative_and_previous_close_not_open(self):
        rows = parse_daily(daily("2025-12-31", 10000) + daily("2026-01-05", 10200, opening=10000)
                           + daily("2026-01-06", 10400, opening=9000), dt.date(2026, 1, 6))
        result = self.split({"up": 3}, rows=rows)
        self.assertEqual(len(result["segments"]), 1)
        self.assertIsNone(result["segments"][0]["triggerDate"])

    def test_first_and_final_trigger_do_not_create_empty_segments(self):
        result = self.split({"up": 0, "down": 0}, end="2026-01-07")
        self.assertEqual([s["tradingDays"] for s in result["segments"]], [1, 1, 1])
        self.assertTrue(all(s["triggerDate"] for s in result["segments"]))
        only = self.split({"up": 0}, start="2026-01-06", end="2026-01-06")
        self.assertEqual(len(only["segments"]), 1)
        self.assertEqual(only["segments"][0]["triggerDate"], "2026-01-06")

    def test_no_trigger_leaves_one_whole_range(self):
        result = self.split({"amplitude": 100})
        self.assertEqual(len(result["segments"]), 1)
        self.assertEqual(result["segments"][0]["tradingDays"], 4)

    def test_missing_board_day_and_missing_yesterday_are_reported(self):
        rows = [row for row in self.rows if row["date"] != "2026-01-06"]
        result = self.split(rows=rows)
        self.assertEqual([i["date"] for i in result["issues"]], ["2026-01-06", "2026-01-07"])
        self.assertEqual(len(result["segments"]), 1)
        self.assertEqual(result["segments"][0]["uncertainDays"], 2)
        result = self.split(rows=self.rows[1:])
        self.assertEqual(result["issues"][0]["date"], "2026-01-05")

    def test_range_intersection_and_no_future_signal(self):
        result = self.split(rows=self.rows[:3])
        self.assertEqual(result["end"], "2026-01-06")
        result = self.split(end="2026-01-05")
        self.assertEqual(len(result["segments"]), 1)
        self.assertIsNone(result["segments"][0]["triggerDate"])
        with self.assertRaises(DataError):
            self.split(start="2026-02-01", end="2026-02-03")
        with self.assertRaises(DataError):
            self.split(rows=[])

    def test_invalid_thresholds_and_disabled_conditions(self):
        for value in ({}, {"up": -1}, {"up": True}, {"up": float("nan")}, {"up": float("inf")},
                      {"up": "3"}, {"unknown": 3}, {"up": 10 ** 1000}):
            with self.subTest(value=value), self.assertRaises(DataError):
                thresholds_from({"thresholds": value})
        self.assertEqual(thresholds_from({"thresholds": {"down": 3.1}}), {"up": None, "down": Fraction(31, 10), "amplitude": None})


class BoardSourceTests(unittest.TestCase):
    def tnf(self, exchange, records, modern=True):
        size, name_offset = (360, 31) if modern else (314, 23)
        blob = bytearray(50)
        for code, name in records:
            record = bytearray(size)
            record[:6] = code.encode("ascii")
            encoded = name.encode("gbk")
            record[name_offset:name_offset + len(encoded)] = encoded
            blob.extend(record)
        path = self.config.parent / f"{exchange}{'s' if modern else 'm'}.tnf"
        path.write_bytes(blob)
        return path

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.config = self.home / "T0002/hq_cache/tdxzs3.cfg"
        self.config.parent.mkdir(parents=True)
        self.config.write_bytes("煤炭|881001|12|1|0|X10\n煤炭|880301|2|1|0|T01\n测试概念|880501|4|1|0|1\n越界|../../a|4|1|0|1\n非板块|600001|4|1|0|1".encode("gbk"))
        self.path = self.home / "vipdoc/sh/lday/sh881001.day"
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes(daily("2025-12-31") + daily("2026-01-05", 10400) + daily("2026-01-06", 10000))
        self.as_of = dt.datetime(2026, 1, 6, 14, 59, tzinfo=TZ)
        self.provider = BoardIndices(self.home, clock=lambda: self.as_of)

    def test_catalog_fallback_identity_and_missing_data(self):
        indices = self.provider.catalog()["indices"]
        self.assertEqual(len(indices), 3)
        self.assertEqual(len([b for b in indices if b["name"] == "煤炭"]), 2)
        self.assertEqual(sum(b["hasDailyData"] for b in indices), 1)
        self.config.rename(self.config.with_name("tdxzs.cfg"))
        self.assertEqual(self.provider.catalog()["indices"], indices)
        for key in ("sh:880301", "../../secret", None, []):
            with self.subTest(key=key), self.assertRaises(DataError):
                self.provider.daily(key)

    def test_industry_chart_reuses_local_periods_baselines_and_daily_returns_without_factors(self):
        from test_market_data import minute
        self.as_of = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        path = self.home / 'vipdoc/sh/fzline/sh881001.lc5'
        path.parent.mkdir(parents=True)
        path.write_bytes(b''.join(minute(dt.date(2026, 1, 6), slot, prices=(104, 105, 103, 104))
                                  for start in (570, 780) for slot in range(start + 5, start + 121, 5)))
        with patch('market_data.now', return_value=self.as_of), patch('market_data.MarketData.factors', side_effect=AssertionError('index requested factors')):
            for period in ('5', '15', '30', '60', '120', 'day', 'week', 'month'):
                result = self.provider.industry_chart('index-sh-881001', period=period)
                self.assertEqual(result['key'], 'index-sh-881001')
                self.assertEqual(result['boardId'], 'sh:881001')
                self.assertEqual(result['meta']['period'], period)
                self.assertEqual(result['meta']['adjustmentKey'], 'none')
                self.assertEqual(result['meta']['instrumentType'], 'industry-index')
                self.assertTrue(result['bars'], period)
            daily_result = self.provider.industry_chart('index-sh-881001', daily=True, history_days=1)
            self.assertEqual(daily_result['key'], 'index-sh-881001')
            self.assertAlmostEqual(daily_result['rows'][0]['returnPct'], -400 / 10400 * 100)
            self.assertTrue(next(row for row in self.provider.catalog()['indices'] if row['id'] == 'sh:881001')['hasMinuteData'])

    def test_industry_chart_missing_files_invalid_identity_and_adjustment_are_explicit(self):
        with patch('market_data.now', return_value=self.as_of):
            missing = self.provider.industry_chart('index-sh-880301')
            self.assertEqual(missing['bars'], [])
            self.assertIn('行业指数', missing['meta']['notice'])
            for key in ('881001', 'index-sh-880501', 'index-sh-999999', '../../secret'):
                with self.subTest(key=key), self.assertRaises(KeyError):
                    self.provider.industry_chart(key)
            for adjust in ('qfq', 'hfq', 'bad'):
                with self.assertRaisesRegex(DataError, '原始指数点位'):
                    self.provider.industry_chart('index-sh-881001', adjustment=adjust)
            for period in ('bad', '7'):
                with self.assertRaises(DataError): self.provider.industry_chart('index-sh-881001', period=period)

    def test_concept_chart_all_periods_and_daily_returns_use_raw_points(self):
        from test_market_data import minute
        self.as_of = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        self.path.with_name('sh880501.day').write_bytes(self.path.read_bytes())
        path = self.home / 'vipdoc/sh/fzline/sh880501.lc5'
        path.parent.mkdir(parents=True)
        path.write_bytes(b''.join(minute(dt.date(2026, 1, 6), slot, prices=(104, 105, 103, 104))
                                  for start in (570, 780) for slot in range(start + 5, start + 121, 5)))
        with patch('market_data.now', return_value=self.as_of), patch('market_data.MarketData.factors', side_effect=AssertionError('concept requested factors')):
            for period in ('5', '15', '30', '60', '120', 'day', 'week', 'month'):
                result = self.provider.index_chart('index-sh-880501', period=period)
                self.assertEqual(result['key'], 'index-sh-880501')
                self.assertEqual(result['meta']['instrumentType'], 'concept-index')
                self.assertEqual(result['meta']['adjustmentKey'], 'none')
                self.assertEqual(result['meta']['volumeUnit'], '原始量')
                self.assertTrue(result['bars'])
            data = self.provider.index_chart('index-sh-880501', daily=True, history_days=1)
            self.assertAlmostEqual(data['rows'][0]['returnPct'], -400 / 10400 * 100)
            with self.assertRaises(KeyError): self.provider.industry_chart('index-sh-880501')
            with self.assertRaises(DataError): self.provider.index_chart('index-sh-880501', adjustment='qfq')

    def test_market_catalog_reads_local_equal_weight_and_median_names_and_invalidates(self):
        from board_indices import TDX_MARKET_INDICES
        names = ['全Ａ等权', '全Ａ中位', '主板等权', '主板中位', '创业等权', '创业中位',
                 '科创等权', '科创中位', '北证等权', '北证中位']
        records = [('000001', '上证指数'), *zip(TDX_MARKET_INDICES, names),
                   ('880001', '总市值'), ('880005', '涨跌家数'), ('880096', 'ETF等权'), ('600001', '股票')]
        self.tnf('sh', records)
        rows = {row['id']: row for row in self.provider.catalog()['indices']}
        for code, name in zip(TDX_MARKET_INDICES, names):
            row = rows['sh:' + code]
            self.assertEqual(row['name'], name)
            self.assertEqual(row['category'], '主要指数')
            self.assertFalse(row['hasDailyData'])
        self.assertIn('全A中位数', rows['sh:880009']['aliases'])
        self.assertIn('quanazhongweishu', rows['sh:880009']['searchKeys'])
        for code in ('880001', '880005', '880096', '600001'):
            self.assertNotIn('sh:' + code, rows)
        self.tnf('sh', [('880009', '本地中位名称')])
        renamed = {row['id']: row for row in self.provider.catalog()['indices']}
        self.assertEqual(renamed['sh:880009']['name'], '本地中位名称')
        self.assertNotIn('sh:880008', renamed)

    def test_market_chart_periods_daily_returns_and_bounded_cycles_keep_raw_points(self):
        from cycle_periods import load_base
        from test_market_data import minute
        self.as_of = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        self.tnf('sh', [('000001', '上证指数'), ('880008', '全Ａ等权'), ('880009', '全Ａ中位')])
        for code in ('000001', '880008', '880009'):
            self.path.with_name('sh' + code + '.day').write_bytes(self.path.read_bytes())
            path = self.home / 'vipdoc/sh/fzline' / ('sh' + code + '.lc5')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b''.join(minute(dt.date(2026, 1, 6), slot, prices=(104, 105, 103, 104))
                                      for start in (570, 780) for slot in range(start + 5, start + 121, 5)))
        with patch('market_data.now', return_value=self.as_of), patch('market_data.MarketData.factors', side_effect=AssertionError('market index requested factors')):
            for code in ('000001', '880008', '880009'):
                key = 'index-sh-' + code
                for period in ('5', '15', '30', '60', '120', 'day', 'week', 'month'):
                    result = self.provider.index_chart(key, period=period)
                    self.assertEqual(result['meta']['instrumentType'], 'market-index')
                    self.assertEqual(result['meta']['adjustmentKey'], 'none')
                    self.assertEqual(result['meta']['volumeUnit'], '原始量')
                    self.assertTrue(result['bars'])
                data = self.provider.index_chart(key, daily=True, history_days=1)
                self.assertAlmostEqual(data['rows'][0]['returnPct'], -400 / 10400 * 100)
                bounded = load_base(None, key, 'day', 'qfq', boards=self.provider, start='2026-01-05 15:00', end='2026-01-06 15:00', clock=self.as_of)
                self.assertEqual(bounded['meta']['instrumentType'], 'market-index')
                self.assertEqual(bounded['bars'][-1][5], 100)
                with self.assertRaises(KeyError): self.provider.industry_chart(key)
                with self.assertRaisesRegex(DataError, '原始指数点位'): self.provider.index_chart(key, adjustment='qfq')

    def test_missing_market_prices_are_explicit_and_directory_names_are_not_invented(self):
        self.tnf('sh', [('880009', '全Ａ中位')])
        with patch('market_data.now', return_value=self.as_of):
            result = self.provider.index_chart('index-sh-880009')
            self.assertEqual(result['bars'], [])
            self.assertIn('大盘指数', result['meta']['notice'])
            with self.assertRaises(KeyError): self.provider.index_chart('index-sh-880008')

    def test_pinyin_preserves_digits_latin_and_phrase_pronunciation(self):
        for name, expected in (
            ("创业板指", ("chuangyebanzhi", "cybz")),
            ("科创50", ("kechuang50", "kc50")),
            ("上证Ａ５０", ("shangzhenga50", "sza50")),
            ("军工ETF", ("jungongetf", "jgetf")),
            ("重庆板块", ("chongqingbankuai", "cqbk")),
            ("银行", ("yinhang", "yh")),
            ("行业", ("hangye", "hy")),
        ):
            with self.subTest(name=name):
                self.assertEqual(pinyin_search_keys(name), expected)

    def test_catalog_pinyin_covers_names_aliases_categories_and_renames(self):
        self.tnf("sz", [("399006", "创业板指")])
        self.tnf("sh", [("000688", "科创50")])
        rows = {row["id"]: row for row in self.provider.catalog()["indices"]}
        self.assertIn("cybz", rows["sz:399006"]["searchKeys"])
        self.assertIn("chuangyebanzhishu", rows["sz:399006"]["searchKeys"])
        self.assertIn("kc50", rows["sh:000688"]["searchKeys"])
        self.assertIn("kcbz", rows["sh:000688"]["searchKeys"])
        self.assertIn("kechuangbanzhi", rows["sh:000688"]["searchKeys"])
        self.assertIn("zhuyaozhishu", rows["sh:000688"]["searchKeys"])
        self.assertIn("meitan", rows["sh:881001"]["searchKeys"])
        self.assertIn("hy", rows["sh:881001"]["searchKeys"])
        from search_utils import matches_pinyin, pinyin_search_sources
        self.assertEqual(rows["sh:000688"]["searchPinyin"],
                         pinyin_search_sources(rows["sh:000688"]["name"], *rows["sh:000688"]["aliases"], "主要指数"))
        self.assertTrue(matches_pinyin(rows["sh:000688"]["searchPinyin"], "kcbz"))
        self.assertTrue(matches_pinyin(rows["sh:881001"]["searchPinyin"], "xy"))
        self.tnf("sz", [("399006", "更新名称")])
        updated = next(row for row in self.provider.catalog()["indices"] if row["id"] == "sz:399006")
        self.assertIn("gengxinmingcheng", updated["searchKeys"])

    def test_unfinished_today_cache_advance_and_file_change(self):
        with patch("board_indices.parse_daily", wraps=parse_daily) as parser:
            self.assertEqual(self.provider.daily("sh:881001")[1][-1]["date"], "2026-01-05")
            self.provider.daily("sh:881001")
            self.assertEqual(parser.call_count, 1)
            self.as_of = self.as_of.replace(hour=15)
            self.assertEqual(self.provider.daily("sh:881001")[1][-1]["date"], "2026-01-06")
            self.assertEqual(parser.call_count, 2)
            self.path.write_bytes(daily("2025-12-31") + daily("2026-01-05", 10500))
            self.assertEqual(self.provider.daily("sh:881001")[1][-1]["close"], 10500)
            self.assertEqual(parser.call_count, 3)

    def test_major_index_catalog_and_exchange_identity_in_both_tnf_versions(self):
        for modern in (False, True):
            with self.subTest(modern=modern):
                self.tnf("sh", [("000001", "上证指数"), ("000688", "科创50"), ("000680", "科创综指"),
                                ("000004", "工业指数"), ("600900", "长江电力"), ("510300", "沪深300ETF")], modern)
                self.tnf("sz", [("399006", "创业板指"), ("399300", "沪深300"), ("000001", "平安银行")], modern)
                self.tnf("bj", [("899050", "北证50"), ("920001", "北交所股票")], modern)
                indices = self.provider.catalog()["indices"]
                by_id = {r["id"]: r for r in indices}
                self.assertEqual(len(indices), 10)  # 7 market indices plus the 3 existing board indices.
                self.assertEqual(indices[0]["id"], "sh:000001")
                self.assertEqual(indices[1]["id"], "sz:399006")
                self.assertEqual(by_id["sz:399006"]["category"], "主要指数")
                self.assertEqual(by_id["bj:899050"]["exchange"], "bj")
                self.assertEqual(by_id["sh:000004"]["category"], "沪市指数")
                self.assertEqual(by_id["sz:399300"]["code"], "399300.SZ")
                self.assertIn("科创板指", by_id["sh:000688"]["aliases"])
                self.assertIn("科创板指", by_id["sh:000680"]["aliases"])
                self.assertFalse(by_id["sz:399006"]["hasDailyData"])
                for invalid in ("sh:600900", "sz:000001", "sh:510300", "bj:920001", "sh:399006"):
                    self.assertNotIn(invalid, by_id)
        self.tnf("sz", [("399006", "本地更新名称")])
        self.assertEqual(next(r["name"] for r in self.provider.catalog()["indices"] if r["id"] == "sz:399006"), "本地更新名称")

    def test_major_index_daily_uses_own_exchange_and_segments(self):
        context = {"dates": ["2026-01-05", "2026-01-06"], "start": "2026-01-05", "end": "2026-01-06", "version": "v1"}
        self.as_of = self.as_of.replace(hour=16)
        for exchange, code, name in (("sz", "399006", "创业板指"), ("sh", "000688", "科创50"), ("bj", "899050", "北证50")):
            self.tnf(exchange, [(code, name)])
            path = self.home / "vipdoc" / exchange / "lday" / f"{exchange}{code}.day"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(daily("2025-12-31") + daily("2026-01-05", 10400) + daily("2026-01-06", 10400))
            if exchange != "sh":
                (self.path.parent / f"sh{code}.day").write_bytes(b"wrong-market-file")
            result = self.provider.segments({"boardId": exchange + ":" + code}, context)
            self.assertEqual(result["board"]["name"], name)
            self.assertTrue(result["board"]["hasDailyData"])
            self.assertEqual([s["tradingDays"] for s in result["segments"]], [1, 1])
            self.assertEqual(result["segments"][0]["reasons"], ["up"])
            path.unlink()
            with self.assertRaisesRegex(DataError, "缺少本地日线"):
                self.provider.daily(exchange + ":" + code)

    def test_market_indices_do_not_require_board_config_and_bad_sources_are_isolated(self):
        self.config.unlink()
        self.tnf("sz", [("399006", "创业板指")])
        result = self.provider.catalog()
        self.assertEqual([r["id"] for r in result["indices"]], ["sz:399006"])
        self.assertTrue(any("板块指数配置" in warning for warning in result["meta"]["warnings"]))
        (self.config.parent / "shs.tnf").write_bytes(b"partial")
        self.tnf("sh", [("000688", "科创50")], modern=False)
        result = self.provider.catalog()
        self.assertEqual({r["id"] for r in result["indices"]}, {"sz:399006", "sh:000688"})
        self.assertTrue(any("shs.tnf" in warning for warning in result["meta"]["warnings"]))
        (self.config.parent / "shm.tnf").write_bytes(b"also-partial")
        self.assertEqual([r["id"] for r in self.provider.catalog()["indices"]], ["sz:399006"])

    def test_corruption_and_future_records(self):
        for blob in (b"broken", daily("2026-01-05", 10000, high=9000), daily("2026-01-05", 0, low=0),
                     struct.pack("<IIIIIfII", 20260230, 1, 1, 1, 1, 0., 0, 0)):
            with self.subTest(blob=blob), self.assertRaises(DataError):
                parse_daily(blob, dt.date(2026, 9, 26))
        future = daily("2026-12-31", 30000)
        self.assertEqual(parse_daily(future, dt.date(2026, 9, 26)), [])

    def test_index_history_only_validates_this_year_and_immediate_predecessor(self):
        cutoff, since = dt.date(2026, 9, 26), dt.date(2026, 1, 1)
        ancient_bad = daily("1995-04-20", 11000, high=10000)
        blob = ancient_bad + daily("2025-12-31") + daily("2026-01-05", 10400)
        # Unsorted historical input must still select the latest prior day.
        rows = parse_daily(blob + daily("2025-12-30", 9000), cutoff, since)
        self.assertEqual([r["date"] for r in rows], ["2025-12-31", "2026-01-05"])
        result = split_dates(rows, ["2026-01-05"], "2026-01-05", "2026-01-05", thresholds_from({}))
        self.assertEqual(result["segments"][0]["change"], 4)
        self.path.write_bytes(blob)
        self.assertEqual(self.provider.daily("sh:881001")[1][0]["date"], "2025-12-31")
        for bad in (daily("2025-12-31", 11000, high=10000) + daily("2026-01-05"),
                    daily("2025-12-31") + daily("2026-01-05", 11000, high=10000)):
            with self.assertRaises(DataError):
                parse_daily(bad, cutoff, since)
        # The year window changes at midnight even if the completed-day cutoff does not.
        self.path.write_bytes(daily("2025-12-30") + daily("2025-12-31"))
        self.as_of = dt.datetime(2025, 12, 31, 16, tzinfo=TZ)
        self.assertEqual(len(self.provider.daily("sh:881001")[1]), 2)
        self.as_of = dt.datetime(2026, 1, 1, 9, tzinfo=TZ)
        self.assertEqual([r["date"] for r in self.provider.daily("sh:881001")[1]], ["2025-12-31"])

    def test_segments_source_dates_and_market_cutoff(self):
        context = {"dates": ["2026-01-05"], "start": "2026-01-01", "end": "2026-01-06", "version": "v1"}
        self.as_of = self.as_of.replace(hour=16)
        result = self.provider.segments({"boardId": "sh:881001"}, context)
        self.assertEqual(result["boardDataEnd"], "2026-01-06")
        self.assertEqual(result["marketDataEnd"], "2026-01-05")
        self.assertEqual(result["start"], result["end"])
        self.assertEqual(result["segments"][0]["reasons"], ["up"])
        self.assertEqual(result["version"], "v1")


if __name__ == "__main__":
    unittest.main()
