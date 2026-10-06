"""Beijing-time factor updates: local reads until the daily 18:00 window."""
import datetime as dt

TZ = dt.timezone(dt.timedelta(hours=8))
UPDATE_HOUR = 18
CACHE_ONLY_ERROR = "北京时间18:00前仅使用本地复权因子缓存；缓存缺失或未覆盖行情日期，请18:00后刷新。"


def local_time(clock):
    return clock.astimezone(TZ) if clock.tzinfo else clock.replace(tzinfo=TZ)


def updates_allowed(clock):
    return local_time(clock).hour >= UPDATE_HOUR


def updated_today(stamp, clock):
    try:
        fetched = local_time(dt.datetime.fromisoformat(stamp))
    except (TypeError, ValueError):
        return False
    current = local_time(clock)
    return fetched.date() == current.date() and fetched.hour >= UPDATE_HOUR and fetched <= current


def next_update(clock):
    current = local_time(clock)
    cutoff = current.replace(hour=UPDATE_HOUR, minute=0, second=0, microsecond=0)
    return cutoff + dt.timedelta(days=current >= cutoff)
