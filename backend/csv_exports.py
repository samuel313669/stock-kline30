"""Export complete filtered rankings and comparison metrics from one version."""
import csv
import io

from market_data import DataError
from period_metrics import INDEX_FIELDS, SUMMARY_FIELDS


LABELS = {"stocks": "参与股票", "scopeTotal": "范围股票", "count": "样本数", "up": "上涨数",
          "down": "下跌数", "flat": "平盘数", "upRate": "上涨占比", "avgReturn": "平均涨跌幅",
          "medianReturn": "中位涨跌幅", "avgAmplitude": "平均振幅", "totalVolume": "总成交量",
          "avgVolume": "平均成交量", "periodReturn": "区间涨跌幅", "amplitude": "区间振幅",
          "tradingDays": "交易日", "upDays": "上涨天数", "downDays": "下跌天数",
          "flatDays": "平盘天数", "avgDailyVolume": "日均成交量"}
RATES = {"upRate", "avgReturn", "medianReturn", "avgAmplitude", "periodReturn", "amplitude"}


def unit(key):
    return "%" if key in RATES else "股" if "Volume" in key else "天" if key.endswith("Days") or key == "tradingDays" else "个"


def csv_bytes(rows):
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    for row in rows:
        # Labels are data rather than spreadsheet formulas.
        writer.writerow(["'" + value if isinstance(value, str) and (
            value.startswith(("\t", "\r", "\n")) or value.lstrip(" \t\r\n").startswith(("=", "+", "-", "@")))
                         else "" if value is None else value for value in row])
    return ("\ufeff" + output.getvalue()).encode("utf-8")


def export_csv(payload, statistics, periods, compare):
    kind, query = payload.get("type"), payload.get("query")
    if kind not in ("market-ranking", "period-ranking", "comparison") or not isinstance(query, dict):
        raise DataError("请选择有效导出类型及查询条件。")
    if not isinstance(query.get("version"), str) or not query["version"]:
        raise DataError("导出必须指定当前行情版本。")
    with statistics.read_snapshot():
        if kind == "comparison":
            result = compare(query)
            rows = [["数据类型", "时段", "指标", "A", "B", "差值B-A", "单位", "差值单位",
                     "A开始", "A结束", "B开始", "B结束", "行情版本", "区间版本", "状态"]]
            def add(label, slot, a, b, diff, fields, status="complete"):
                for field in fields:
                    rows.append([label, slot, LABELS[field], a.get(field), b.get(field), diff.get(field),
                                 unit(field), "百分点" if field in RATES else unit(field),
                                 result["a"]["start"], result["a"]["end"], result["b"]["start"], result["b"]["end"],
                                 result["version"], result.get("periodStats", {}).get("periodVersion"), status])
            fields = ("stocks", "count", "up", "down", "flat", "upRate", "avgReturn", "avgAmplitude", "totalVolume", "avgVolume")
            for a, b, diff in zip(result["a"]["summary"], result["b"]["summary"], result["difference"]):
                add("分钟时段", a["slot"], a, b, diff, fields)
            add("分钟合计", "全部", result["a"]["overallSummary"], result["b"]["overallSummary"], result["overallDifference"], fields)
            if "referenceIndex" in result:
                add(result["referenceIndex"]["name"], "日线", result["a"]["indexStats"], result["b"]["indexStats"], result["indexDifference"], INDEX_FIELDS)
            elif result.get("indexError"):
                add("参考指数", "日线", {}, {}, {}, INDEX_FIELDS, "error: " + result["indexError"])
            if query.get("includePeriodStats"):
                data = result.get("periodStats", {})
                add("股票整段", "日线", data.get("a", {}).get("summary", {}), data.get("b", {}).get("summary", {}),
                    data.get("difference", {}), SUMMARY_FIELDS, result.get("periodStatus", "pending"))
        else:
            if query.get("ranges") is not None:
                raise DataError("排名导出只支持一个已应用区间。")
            result = (statistics if kind == "market-ranking" else periods).query(query, export=True)
            fields = (("count", "up", "down", "flat", "upRate", "avgReturn", "avgAmplitude", "totalVolume", "avgVolume")
                      if kind == "market-ranking" else ("periodReturn", "amplitude", "tradingDays", "upDays", "downDays", "flatDays", "totalVolume", "avgDailyVolume"))
            rows = [["股票代码", "股票名称", "市场", "开始日期", "结束日期", "时段", "行情版本", "区间版本",
                     *[LABELS[field] + " / " + unit(field) for field in fields]]]
            for row in result["ranking"]:
                rows.append([row["key"], row["name"], row.get("exchange"), result["start"], result["end"], result.get("slot", "日线"),
                             result["version"], result.get("periodVersion"), *[row.get(field) for field in fields]])
        return csv_bytes(rows)
