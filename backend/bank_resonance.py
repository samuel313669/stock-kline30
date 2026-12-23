"""Manual bank and oil resonance grouping with cached bank indices."""
from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
import copy
import datetime as dt
from fractions import Fraction
import json
import math
import os
from pathlib import Path
import re
import threading
import time
import uuid

from comparison_filter import daily_records
from factor_sync import cached_day_factors, fetch_day_factors
from industry_indices import aggregate_daily
from market_data import DataError, valid_factor
from market_stats import StatsNotReady
from runtime_support import redact

ALGORITHM_VERSION = 1
WINDOW_DAYS = 240
THRESHOLD_PERCENT = 60
BANK_INDUSTRY_ID = "industry:X50"
BANK_REFERENCE_NAME = "银行 · 等权"
OIL_INDUSTRY_ID = "industry:X11"
OIL_REFERENCE_NAME = "石油 · 等权"
GROUP_SPECS = (
    ("bank-resonance", f"银行共振{THRESHOLD_PERCENT}+", "index-custom-equal-bank-resonance"),
    ("bank-opposite", f"银行反向{THRESHOLD_PERCENT}+", "index-custom-equal-bank-opposite"),
    ("bank-remainder", "银行其余", "index-custom-equal-bank-remainder"),
)
OIL_GROUP_NAMES = {
    "oil-resonance": f"石油共振{THRESHOLD_PERCENT}+",
    "oil-opposite": f"石油反向{THRESHOLD_PERCENT}+",
    "oil-remainder": "石油剩余",
}
KEY_TO_GROUP = {index_key: group_id for group_id, _, index_key in GROUP_SPECS}
CUSTOM_KEY_PATTERN = re.compile(r"index-custom-equal-bank-(?:resonance|opposite|remainder)")
FACTOR_CODE_PATTERN = re.compile(r"[0-9]{6}\.(?:SH|SZ|BJ)")


def is_custom_key(value):
    return isinstance(value, str) and CUSTOM_KEY_PATTERN.fullmatch(value) is not None


def is_st_name(value):
    name = str(value or "").strip().upper()
    return name.startswith("ST") or name.startswith("*ST")


def valid_day_factor_payload(day, payload):
    if (not isinstance(payload, dict) or payload.get("source") != "Tushare"
            or payload.get("date") != day or not isinstance(payload.get("fetchedAt"), str)):
        return False
    values = payload.get("factors")
    return isinstance(values, dict) and bool(values) and all(
        isinstance(code, str) and FACTOR_CODE_PATTERN.fullmatch(code)
        and type(value) in (int, float) and math.isfinite(value) and value > 0
        for code, value in values.items())


def read_day_factor_cache(directory, day):
    path = Path(directory) / "days" / f"{day}.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload.get("factors") if valid_day_factor_payload(day, payload) else None


def adjusted_value(value, factor):
    try:
        return Fraction(str(value)) * Fraction(str(factor))
    except (ValueError, ZeroDivisionError, TypeError):
        return None


def price_direction(before, after):
    if before is None or after is None or before <= 0 or after <= 0:
        return None
    if after > before:
        return 1
    if after < before:
        return -1
    return 0


class BankResonance:
    """One manually refreshed snapshot shared by groups and custom indices."""

    def __init__(self, owner):
        self.owner = owner
        self.cache_dir = getattr(owner.provider, "cache_dir", owner.path.parent / "factors")
        self.lock = threading.RLock()
        self._snapshot_loaded = False
        self._snapshot = None

    def _connect(self):
        db = self.owner._connect()
        db.execute("""CREATE TABLE IF NOT EXISTS bank_resonance_snapshots (
            version TEXT PRIMARY KEY, algorithm INTEGER NOT NULL, created_at INTEGER NOT NULL,
            as_of TEXT NOT NULL, payload BLOB NOT NULL)""")
        return db

    def latest_snapshot(self):
        with self.lock:
            if self._snapshot_loaded:
                return copy.deepcopy(self._snapshot)
            from indicator_stats import unpacked
            snapshot = None
            try:
                with closing(self._connect()) as db:
                    row = db.execute("""SELECT payload FROM bank_resonance_snapshots
                        WHERE algorithm=? ORDER BY created_at DESC LIMIT 1""",
                                     (ALGORITHM_VERSION,)).fetchone()
                if row:
                    candidate = unpacked(row[0])
                    if (isinstance(candidate, dict) and candidate.get("algorithmVersion") == ALGORITHM_VERSION
                            and isinstance(candidate.get("groups"), dict)
                            and isinstance(candidate.get("indices"), dict)
                            and isinstance(candidate.get("window"), dict)):
                        snapshot = candidate
            except Exception:
                snapshot = None
            self._snapshot = snapshot
            self._snapshot_loaded = True
            return copy.deepcopy(snapshot)

    def _save_snapshot(self, snapshot):
        from indicator_stats import packed
        payload = packed(snapshot)
        with closing(self._connect()) as db:
            with db:
                db.execute("INSERT OR REPLACE INTO bank_resonance_snapshots VALUES (?,?,?,?,?)",
                           (snapshot["version"], ALGORITHM_VERSION, time.time_ns(),
                            snapshot["asOf"], payload))
                db.execute("""DELETE FROM bank_resonance_snapshots WHERE version NOT IN (
                    SELECT version FROM bank_resonance_snapshots ORDER BY created_at DESC LIMIT 3)""")
        with self.lock:
            self._snapshot = copy.deepcopy(snapshot)
            self._snapshot_loaded = True

    @staticmethod
    def _placeholder_groups():
        return {
            group_id: {"id": group_id, "name": name, "indexKey": index_key, "count": 0,
                       "codes": [], "members": []}
            for group_id, name, index_key in GROUP_SPECS
        }

    def summary(self):
        snapshot = self.latest_snapshot()
        with self.owner.lock:
            job_id = self.owner.latest.get("bank-resonance")
            active = self.owner.jobs.get(job_id) if job_id else None
            job = self.owner.status(job_id) if active else None
        if not snapshot:
            return {"generated": False, "status": "empty", "algorithmVersion": ALGORITHM_VERSION,
                    "refreshThresholdPct": THRESHOLD_PERCENT,
                    "groups": self._placeholder_groups(), "indices": self.catalog(),
                    "job": job, "message": "尚未生成银行共振快照，请手动刷新。"}
        groups = copy.deepcopy(snapshot["groups"])
        indices = self.catalog(snapshot)
        return {"generated": True, "status": "ready", "algorithmVersion": ALGORITHM_VERSION,
                "refreshThresholdPct": THRESHOLD_PERCENT,
                "version": snapshot["version"], "computedAt": snapshot["computedAt"],
                "asOf": snapshot["asOf"], "window": copy.deepcopy(snapshot["window"]),
                "bankReference": copy.deepcopy(snapshot["bankReference"]),
                "oilGrouping": snapshot.get("oilGrouping"),
                "diagnostics": copy.deepcopy(snapshot["diagnostics"]),
                "groups": groups, "indices": indices, "job": job}

    def catalog(self, snapshot=None):
        snapshot = copy.deepcopy(snapshot) if snapshot is not None else self.latest_snapshot()
        rows = []
        for group_id, name, index_key in GROUP_SPECS:
            group = snapshot["groups"].get(group_id, {}) if snapshot else {}
            count = int(group.get("count", 0))
            drawable = bool(snapshot and snapshot["indices"].get(index_key, {}).get("bars"))
            rows.append({
                "id": index_key, "key": index_key, "name": group.get("name", name) + " · 等权",
                "code": None, "exchange": None, "category": "自定义", "synthetic": True,
                "custom": True, "generated": bool(snapshot), "calculationMethod": "equal",
                "source": "银行共振快照 · 成分股前复权归一化价格合成",
                "industryLevel": "自定义共振", "memberTotal": count,
                "hasDailyData": drawable, "hasMinuteData": False,
                "snapshotAt": snapshot.get("computedAt") if snapshot else None,
                "snapshotAsOf": snapshot.get("asOf") if snapshot else None,
                "group": group_id,
                "unavailableReason": None if drawable else (
                    "当前分组没有可绘制成分股。" if snapshot else "请先手动刷新银行共振指数。")
            })
        return rows

    def start(self, payload):
        if not isinstance(payload, dict):
            raise DataError("银行共振刷新参数须为JSON对象。")
        if payload.get("refresh") is not None and type(payload.get("refresh")) is not bool:
            raise DataError("刷新标志须为布尔值。")
        identity = "bank-resonance"
        with self.owner.lock:
            old_id = self.owner.latest.get(identity)
            old = self.owner.jobs.get(old_id) if old_id else None
            if old and old.get("status") in ("queued", "running"):
                return self.owner.status(old["id"])
            job_id = uuid.uuid4().hex
            self.owner.jobs[job_id] = {
                "id": job_id, "status": "queued", "phase": "等待银行共振刷新",
                "processed": 0, "total": WINDOW_DAYS + 1, "cached": 0, "success": 0, "excluded": 0,
                "warnings": [], "consumer": "bank-resonance", "identity": identity, "spec": identity,
                "startedAt": self.owner.clock().isoformat(timespec="seconds")}
            self.owner.latest[identity] = job_id
            worker = threading.Thread(target=self._build, args=(job_id, self.owner.clock()), daemon=True)
            self.owner.workers = [item for item in self.owner.workers if item.is_alive()] + [worker]
            worker.start()
        return self.owner.status(job_id)

    def _read_rows(self, stock, start, end):
        path = self.owner.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
        return daily_records(path, dt.date.fromisoformat(start), dt.date.fromisoformat(end))[0]

    def _factor_dates(self, calendar):
        if len(calendar) < WINDOW_DAYS + 1:
            raise DataError(f"交易日历不足{WINDOW_DAYS + 1}日，无法计算银行共振。")
        returns = calendar[-WINDOW_DAYS:]
        baseline = calendar[-(WINDOW_DAYS + 1)]
        return baseline, returns, [baseline, *returns]

    def _ensure_factors(self, job_id, dates, clock, universe_codes):
        directory = self.cache_dir
        backfilled = 0
        values = {}
        with self.owner.lock:
            self.owner._progress(job_id, phase="检查240日复权因子缓存", total=len(dates), processed=0)
        for index, day in enumerate(dates):
            self.owner._check(job_id)
            cached = read_day_factor_cache(directory, day)
            if cached is None:
                try:
                    cached, _ = cached_day_factors(
                        day, directory, clock,
                        lambda value: fetch_day_factors(value, self.owner.provider.network_gate),
                        allow_early=day < clock.date().isoformat(),
                        cache_only=not getattr(self.owner.provider, "allow_factor_network", True))
                except DataError as exc:
                    raise DataError(f"补齐{day}复权因子失败：{exc}") from exc
                backfilled += 1
            values[day] = {code: value for code, value in cached.items()
                           if code in universe_codes and type(value) in (int, float)
                           and math.isfinite(value) and value > 0}
            if index % 10 == 0 or index + 1 == len(dates):
                with self.owner.lock:
                    self.owner._progress(job_id, processed=index + 1, phase="补齐缺失复权因子" if backfilled else "读取本地复权因子",
                                         cached=index + 1 - backfilled)
        by_code = defaultdict(dict)
        for day, day_values in values.items():
            for code, value in day_values.items():
                by_code[code][day] = value
        return by_code, backfilled

    def _reference_directions(self, stocks, baseline, returns, factors, name):
        prepared = {}
        for stock in stocks:
            try:
                prepared[stock["key"]] = self._read_rows(stock, baseline, returns[-1])
            except (DataError, OSError):
                prepared[stock["key"]] = {}
        normalized = {}
        for day in [baseline, *returns]:
            total = Fraction(0)
            count = 0
            for stock in stocks:
                rows = prepared[stock["key"]]
                base = rows.get(baseline)
                row = rows.get(day)
                base_factor = factors.get(stock["code"], {}).get(baseline)
                day_factor = factors.get(stock["code"], {}).get(day)
                if not base or not row or not valid_factor(baseline, base_factor) or not valid_factor(day, day_factor):
                    continue
                base_value = adjusted_value(base["close"], base_factor)
                day_value = adjusted_value(row["close"], day_factor)
                if base_value is None or day_value is None or base_value <= 0:
                    continue
                total += day_value / base_value * 1000
                count += 1
            if not count:
                raise DataError(f"{name}指数在{day}没有完整成分样本，请刷新行情或复权因子。")
            normalized[day] = total / count
        directions = []
        previous = normalized[baseline]
        for day in returns:
            current = normalized[day]
            directions.append(price_direction(previous, current))
            previous = current
        if any(value is None for value in directions):
            raise DataError(f"{name}指数240日收益序列不完整。")
        return normalized, directions

    def _inspect_stock(self, stock, baseline, returns, factors, references):
        stock_factors = factors.get(stock["code"], {})
        try:
            rows = self._read_rows(stock, baseline, returns[-1])
        except (DataError, OSError):
            return {key: self._direction_metric([], direction, 0, "缺少本地日线")
                    for key, direction in references.items()}
        common = missing_factor = missing_row = 0
        directions = [None] * len(returns)
        for index, (previous_day, day) in enumerate(zip([baseline, *returns], returns)):
            before = rows.get(previous_day)
            current = rows.get(day)
            before_factor = stock_factors.get(previous_day)
            current_factor = stock_factors.get(day)
            if not before or not current:
                missing_row += 1
                continue
            if not valid_factor(previous_day, before_factor) or not valid_factor(day, current_factor):
                missing_factor += 1
                continue
            before_value = adjusted_value(before["close"], before_factor)
            current_value = adjusted_value(current["close"], current_factor)
            direction = price_direction(before_value, current_value)
            if direction is None:
                missing_factor += 1
                continue
            common += 1
            directions[index] = direction
        reason = None
        if common < WINDOW_DAYS:
            details = []
            if missing_row:
                details.append(f"行情缺失{missing_row}日")
            if missing_factor:
                details.append(f"因子缺失{missing_factor}日")
            reason = f"240日有效样本不足（{common}/{WINDOW_DAYS}" + ("；" + "、".join(details) if details else "") + "）"
        bank = self._direction_metric(directions, references["bank"], common, reason)
        result = {"bank": bank}
        if "oil" in references and self._matched_group(bank) == "remainder":
            result["oil"] = self._direction_metric(directions, references["oil"], common, reason)
        return result

    @staticmethod
    def _direction_metric(directions, reference, common, reason):
        same = opposite = 0
        for direction, reference_direction in zip(directions, reference):
            if direction and reference_direction:
                if direction == reference_direction:
                    same += 1
                else:
                    opposite += 1
        denominator = same + opposite
        return {"same": same, "opposite": opposite, "common": common,
                "denominator": denominator, "samePct": same / denominator * 100 if denominator else None,
                "oppositePct": opposite / denominator * 100 if denominator else None,
                "reason": reason or ("240日内没有非平盘样本" if not denominator else None)}

    @staticmethod
    def _matched_group(metric):
        denominator = metric["denominator"]
        if metric["common"] == WINDOW_DAYS and denominator:
            if metric["same"] * 100 > THRESHOLD_PERCENT * denominator:
                return "resonance"
            if metric["opposite"] * 100 > THRESHOLD_PERCENT * denominator:
                return "opposite"
        return "remainder"

    def _classify(self, job_id, universe, bank_stocks, baseline, returns, factors, references):
        with self.owner.lock:
            phase = "计算银行共振和石油子分组" if "oil" in references else "计算个股与银行共振"
            self.owner._progress(job_id, phase=phase, total=len(universe), processed=0)
        workers = max(1, min(12, os.cpu_count() or 4))
        metrics, oil_metrics = {}, {}
        completed = 0
        pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="bank-resonance")
        pending = {pool.submit(self._inspect_stock, stock, baseline, returns, factors, references): stock
                   for stock in universe}
        try:
            for future in as_completed(pending):
                self.owner._check(job_id)
                stock = pending[future]
                try:
                    result = future.result()
                except Exception as exc:
                    result = {key: self._direction_metric([], direction, 0, redact(str(exc)))
                              for key, direction in references.items()}
                metrics[stock["key"]] = {**stock, **result["bank"]}
                if "oil" in result:
                    oil_metrics[stock["key"]] = {**stock, **result["oil"]}
                completed += 1
                if completed % 20 == 0 or completed == len(universe):
                    with self.owner.lock:
                        self.owner._progress(job_id, processed=completed, success=completed)
        finally:
            for future in pending:
                future.cancel()
            pool.shutdown(wait=True, cancel_futures=True)

        bank_rank = {stock["key"]: index for index, stock in enumerate(bank_stocks)}
        members = self._split_groups("bank", metrics.values(), bank_rank)
        oil_members = self._split_groups("oil", (oil_metrics[row["key"]] for row in members["bank-remainder"])) if "oil" in references else None
        return metrics, members, oil_members

    def _split_groups(self, prefix, metrics, forced=None):
        forced = forced or {}
        members = {suffix: [] for suffix in ("resonance", "opposite", "remainder")}
        for metric in metrics:
            if metric["key"] in forced:
                metric["forcedBank"] = True
                group = "resonance"
            else:
                group = self._matched_group(metric)
            if group == "remainder" and not metric.get("reason"):
                metric["reason"] = f"同向与反向占比均未超过{THRESHOLD_PERCENT}%"
            members[group].append(metric)

        members["resonance"].sort(key=lambda row: (
            0 if row.get("forcedBank") else 1,
            forced[row["key"]] if row.get("forcedBank") else
            -(row.get("samePct") or 0), row["key"]))
        members["opposite"].sort(key=lambda row: (-(row.get("oppositePct") or 0), row["key"]))
        members["remainder"].sort(key=lambda row: row["key"])
        return {f"{prefix}-{suffix}": rows for suffix, rows in members.items()}

    @staticmethod
    def _public_member(row):
        return {"key": row["key"], "name": row["name"], "code": row["code"],
                "commonDays": row.get("common", 0), "denominator": row.get("denominator", 0),
                "samePct": round(row["samePct"], 4) if row.get("samePct") is not None else None,
                "oppositePct": round(row["oppositePct"], 4) if row.get("oppositePct") is not None else None,
                "forcedBank": bool(row.get("forcedBank")), "reason": row.get("reason")}

    def _public_group(self, group_id, name, rows):
        return {"id": group_id, "name": name, "count": len(rows),
                "codes": [row["key"] for row in rows],
                "members": [self._public_member(row) for row in rows]}

    def _synthesize_group(self, job_id, group_id, member_rows, baseline, returns, factors, kind):
        members = {row["key"]: row for row in member_rows}
        accumulators = {day: {"count": 0, "open": 0.0, "high": 0.0, "low": 0.0, "close": 0.0,
                              "volume": 0, "amount": 0.0,
                              "volume_ok": True, "amount_ok": True, "reasons": defaultdict(int)}
                        for day in returns}
        for index, stock in enumerate(member_rows, 1):
            self.owner._check(job_id)
            try:
                rows = self._read_rows(stock, baseline, returns[-1])
            except (DataError, OSError):
                for day in returns:
                    accumulators[day]["reasons"]["缺少本地日线"] += 1
                continue
            base = rows.get(baseline)
            base_factor = factors.get(stock["code"], {}).get(baseline)
            if not base or not valid_factor(baseline, base_factor):
                for day in returns:
                    accumulators[day]["reasons"]["缺少基准日行情或复权因子"] += 1
                continue
            try:
                base_value = float(base["close"]) * float(base_factor)
            except (TypeError, ValueError):
                base_value = None
            if base_value is None or not math.isfinite(base_value) or base_value <= 0:
                for day in returns:
                    accumulators[day]["reasons"]["基准收盘或复权因子无效"] += 1
                continue
            for day in returns:
                row = rows.get(day)
                day_factor = factors.get(stock["code"], {}).get(day)
                if not row:
                    accumulators[day]["reasons"]["缺少当日完整行情"] += 1
                    continue
                if not valid_factor(day, day_factor):
                    accumulators[day]["reasons"]["缺少当日复权因子"] += 1
                    continue
                try:
                    scale = float(day_factor) / base_value
                except (TypeError, ValueError, ZeroDivisionError):
                    accumulators[day]["reasons"]["当日复权因子无效"] += 1
                    continue
                state = accumulators[day]
                state["count"] += 1
                for field in ("open", "high", "low", "close"):
                    state[field] += float(row[field]) * scale * 1000
                volume = row.get("volume")
                if type(volume) is int and volume >= 0:
                    state["volume"] += volume
                else:
                    state["volume_ok"] = False
                amount = row.get("amount")
                if type(amount) in (int, float) and math.isfinite(amount) and amount >= 0:
                    state["amount"] += float(amount)
                else:
                    state["amount_ok"] = False
            if index % 50 == 0 or index == len(member_rows):
                with self.owner.lock:
                    self.owner._progress(job_id, phase=f"合成{next(name for gid, name, _ in GROUP_SPECS if gid == group_id)}",
                                         processed=index, total=len(member_rows))
        bars, coverage = [], []
        for day in returns:
            state = accumulators[day]
            count = state["count"]
            reasons = dict(state["reasons"])
            coverage.append({"date": day, "eligible": count, "missing": len(members) - count,
                             "total": len(members), "reasons": reasons})
            if not count:
                continue
            bars.append([day, "15:00", float(state["open"] / count), float(state["high"] / count),
                         float(state["low"] / count), float(state["close"] / count),
                         state["volume"] if state["volume_ok"] else None,
                         state["amount"] if state["amount_ok"] else None])
        return {"group": group_id, "memberTotal": len(members), "kind": kind, "bars": bars,
                "coverage": coverage, "baseline": baseline}

    def _build(self, job_id, clock):
        from indicator_stats import Cancelled
        try:
            with self.owner.build_lock:
                self.owner._check(job_id)
                with self.owner.lock:
                    self.owner._progress(job_id, status="running", phase="读取交易日历")
                calendar, calendar_source, _ = self.owner.industry_indices.calendar()
                baseline, returns, factor_dates = self._factor_dates(calendar)
                industry = {row["id"]: row for row in self.owner.provider.groups()["groups"]["industry"]}
                bank_group = industry.get(BANK_INDUSTRY_ID)
                if not bank_group:
                    raise DataError("通达信行业分类中缺少“银行”行业。")
                catalog = {row["key"]: row for row in self.owner.provider.catalog()["stocks"]}
                bank_stocks = [catalog[key] for key in bank_group["codes"] if key in catalog]
                if not bank_stocks:
                    raise DataError("银行行业没有可用的A股成员。")
                oil_stocks = [catalog[key] for key in industry.get(OIL_INDUSTRY_ID, {}).get("codes", []) if key in catalog]
                excluded_bj = [stock for stock in catalog.values() if stock.get("exchange") == "bj"]
                excluded_st = [stock for stock in catalog.values()
                               if stock.get("exchange") != "bj" and is_st_name(stock.get("name"))]
                universe = [stock for stock in catalog.values()
                            if stock.get("exchange") != "bj" and not is_st_name(stock.get("name"))]
                universe_map = {stock["key"]: stock for stock in universe}
                for stock in bank_stocks:
                    universe_map.setdefault(stock["key"], stock)
                universe = list(universe_map.values())
                codes = {stock["code"] for stock in [*universe, *oil_stocks]}
                factors, backfilled = self._ensure_factors(job_id, factor_dates, clock, codes)
                bank_closes, bank_directions = self._reference_directions(bank_stocks, baseline, returns, factors, "银行等权")
                references = {"bank": bank_directions}
                oil_grouping = {"parentGroupId": "bank-remainder", "status": "unavailable"}
                if oil_stocks:
                    try:
                        _, references["oil"] = self._reference_directions(oil_stocks, baseline, returns, factors, "石油等权")
                    except DataError as exc:
                        oil_grouping["message"] = str(exc)
                else:
                    oil_grouping["message"] = "通达信石油行业没有可用的A股成员。"
                metrics, groups, oil_groups = self._classify(job_id, universe, bank_stocks, baseline, returns,
                                                             factors, references)
                if oil_groups is not None:
                    oil_grouping.update(status="ready", reference={"id": OIL_INDUSTRY_ID, "name": OIL_REFERENCE_NAME,
                        "memberTotal": len(oil_stocks)}, groups={group_id: self._public_group(group_id, name, oil_groups[group_id])
                        for group_id, name in OIL_GROUP_NAMES.items()})
                indices = {}
                for seq, (group_id, group_name, index_key) in enumerate(GROUP_SPECS, 1):
                    with self.owner.lock:
                        self.owner._progress(job_id, phase=f"合成{group_name}（{seq}/{len(GROUP_SPECS)}）",
                                             processed=len(universe), total=len(universe))
                    indices[index_key] = self._synthesize_group(job_id, group_id, groups[group_id],
                                                                baseline, returns, factors,
                                                                "equal")
                public_groups = {group_id: {**self._public_group(group_id, name, groups[group_id]), "indexKey": index_key}
                                 for group_id, name, index_key in GROUP_SPECS}
                computed_at = clock.isoformat(timespec="seconds")
                snapshot = {
                    "version": job_id, "algorithmVersion": ALGORITHM_VERSION,
                    "computedAt": computed_at, "asOf": returns[-1],
                    "window": {"days": WINDOW_DAYS, "start": returns[0], "baseline": baseline,
                                "end": returns[-1], "thresholdPct": THRESHOLD_PERCENT},
                    "bankReference": {"id": BANK_INDUSTRY_ID, "name": BANK_REFERENCE_NAME,
                                      "memberTotal": len(bank_stocks),
                                      "baselineClose": float(bank_closes[baseline])},
                    "groups": public_groups, "oilGrouping": oil_grouping, "indices": indices,
                    "diagnostics": {
                        "universe": len(universe), "excludedSt": len(excluded_st),
                        "excludedBj": len(excluded_bj), "eligible240": sum(
                            row["common"] == WINDOW_DAYS for row in metrics.values()),
                        "insufficient": sum(row["common"] < WINDOW_DAYS for row in metrics.values()),
                        "bankMembers": len(bank_stocks),
                        "nonBankResonant": public_groups["bank-resonance"]["count"] - len(bank_stocks),
                        "nonBankOpposite": public_groups["bank-opposite"]["count"],
                        "remainder": public_groups["bank-remainder"]["count"],
                        "factorDates": len(factor_dates), "factorBackfilled": backfilled,
                        "calendarSource": calendar_source}
                }
                with self.owner.lock:
                    self.owner._check(job_id)
                    self._save_snapshot(snapshot)
                    self.owner._progress(job_id, status="complete", phase="银行共振刷新完成",
                                         version=job_id, processed=len(universe), total=len(universe),
                                         success=len(universe), cached=len(factor_dates) - backfilled)
        except Cancelled:
            with self.owner.lock:
                if self.owner.jobs[job_id]["status"] != "cancelled":
                    self.owner._progress(job_id, status="cancelled", phase="银行共振刷新已取消")
        except Exception as exc:
            with self.owner.lock:
                if self.owner.jobs[job_id]["status"] != "cancelled":
                    self.owner._progress(job_id, status="failed", phase="银行共振刷新失败",
                                         error=redact(str(exc)))

    def query(self, payload):
        version = payload.get("version") if isinstance(payload, dict) else None
        snapshot = self.latest_snapshot()
        if not snapshot or snapshot.get("version") != version:
            raise StatsNotReady("银行共振快照不存在或已失效，请手动刷新。")
        return copy.deepcopy(snapshot)

    def read(self, key, *, end=None):
        if not is_custom_key(key):
            raise DataError("自定义指数标识无效。")
        snapshot = self.latest_snapshot()
        if not snapshot:
            raise DataError("尚未生成银行共振快照，请先手动刷新。")
        index = snapshot["indices"].get(key)
        if not index:
            raise DataError("银行共振指数不存在。")
        bars = index["bars"]
        coverage = index["coverage"]
        if end is not None:
            bars = [row for row in bars if row[0] <= end]
            coverage = [row for row in coverage if row["date"] <= end]
        if not bars:
            raise DataError("当前分组没有可绘制成分股。")
        records = [{"date": row[0], "open": row[2], "high": row[3], "low": row[4],
                    "close": row[5], "volume": row[6], "amount": row[7]} for row in bars]
        return {"id": key, "baseline": index["baseline"], "version": snapshot["version"]}, records, coverage, snapshot

    def chart(self, key, baseline=None, *, period="day", history_days=None, refresh=False,
              daily=False, all_history=False, end=None):
        if not is_custom_key(key):
            raise DataError("自定义指数标识无效。")
        if period not in ("day", "week", "month"):
            raise DataError("银行共振自定义指数仅支持日、周、月周期。")
        if history_days is not None and (type(history_days) is not int or history_days < 1):
            raise DataError("自定义指数历史范围须为正整数。")
        snapshot = self.latest_snapshot()
        if not snapshot:
            raise DataError("尚未生成银行共振快照，请先手动刷新。")
        index = snapshot["indices"].get(key)
        if not index:
            raise DataError("银行共振指数不存在。")
        bars = index["bars"]
        coverage = index["coverage"]
        if not bars:
            raise DataError("当前分组没有可绘制成分股。")
        if history_days is not None and history_days < len(bars):
            bars = bars[-history_days:]
            first_day = bars[0][0]
            coverage = [item for item in coverage if item["date"] >= first_day]
        group_id = KEY_TO_GROUP[key]
        group = snapshot["groups"][group_id]
        name = group["name"] + " · 等权"
        meta = {
            "source": "银行共振快照 · 成分股前复权归一化价格合成",
            "synthetic": True, "custom": True, "instrumentType": "custom-index",
            "period": period, "adjustmentKey": "none", "adjustment": "成分股前复权归一化价格",
            "volumeUnit": "股", "amountUnit": "元", "calculationMethod": "equal",
            "memberTotal": index["memberTotal"], "industryLevel": "自定义共振",
            "baselineDate": index["baseline"], "calendarSource": snapshot["diagnostics"].get("calendarSource"),
            "dataEnd": index["bars"][-1][0] if index["bars"] else None,
            "cutoff": str(snapshot.get("asOf") or "")[:10] or None,
            "notice": "历史使用本次银行共振快照成员；缺失行情或复权因子不补值。",
            "periodNotice": "历史使用本次银行共振快照成员；缺失行情或复权因子不补值。",
            "algorithmVersion": ALGORITHM_VERSION, "updatedAt": snapshot["computedAt"],
            "snapshotAsOf": snapshot["asOf"], "windowDays": snapshot["window"]["days"],
            "thresholdPct": snapshot["window"]["thresholdPct"],
            "group": group_id, "groupName": group["name"],
            "historyNotice": f"固定基期 {index['baseline']} · 基准日收盘1000点 · 仅最近{snapshot['window']['days']}日"
        }
        if daily:
            by_day = {row[0]: row for row in index["bars"]}
            calendar = [item["date"] for item in index["coverage"]] or [row[0] for row in index["bars"]]
            selected = calendar[-history_days:] if history_days else calendar
            returns = []
            for day in selected:
                position = calendar.index(day)
                previous_day = calendar[position - 1] if position else index["baseline"]
                previous_bar = by_day.get(previous_day) if position else None
                previous_close = previous_bar[5] if position and previous_bar else (1000 if not position else None)
                current_bar = by_day.get(day)
                if not current_bar or previous_close is None or previous_close <= 0:
                    returns.append({"date": day, "baselineDate": previous_day,
                                    "returnPct": None, "returnRatio": None,
                                    "reason": "当日或前一日零有效样本，缺少合成收盘价。"})
                    continue
                current_close = current_bar[5]
                pct_ratio = (Fraction(str(current_close)) / Fraction(str(previous_close)) - 1) * 100
                returns.append({"date": day, "baselineDate": previous_day,
                                "returnPct": float(pct_ratio),
                                "returnRatio": [str(pct_ratio.numerator), str(pct_ratio.denominator)],
                                "reason": None})
            daily_coverage = index["coverage"][-history_days:] if history_days else index["coverage"]
            return {"id": key, "key": key, "name": name, "code": None,
                    "category": "自定义", "synthetic": True, "rows": returns, "coverage": daily_coverage,
                    "meta": {**meta, "validDays": sum(row["returnPct"] is not None for row in returns)}}
        rows = [{"date": row[0], "open": row[2], "high": row[3], "low": row[4],
                 "close": row[5], "volume": row[6], "amount": row[7]} for row in bars]
        starts = {}
        if period in ("week", "month"):
            calendar = [item["date"] for item in coverage] or [row["date"] for row in rows]
            rows, starts = aggregate_daily(rows, calendar, period)
        return {"id": key, "key": key, "name": name, "code": None,
                "category": "自定义", "synthetic": True,
                "bars": [[row["date"], "15:00", row["open"], row["high"], row["low"],
                          row["close"], row["volume"], row["amount"]] for row in rows],
                "coverage": coverage, "periodStarts": starts, "meta": meta}
