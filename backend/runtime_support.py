"""Snapshot reads, shared network pacing and credential-safe local diagnostics."""
from contextlib import contextmanager, ExitStack
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import threading
import tempfile
import time

request_context = threading.local()


def file_fingerprints(paths):
    """Read requested file metadata once per directory, including missing files."""
    directories, result = {}, {}
    for value in paths:
        key = os.fspath(value)
        directory, name = os.path.split(key)
        result[key] = None
        directories.setdefault(directory or ".", {}).setdefault(os.path.normcase(name), []).append(key)
    for directory, names in directories.items():
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    keys = names.get(os.path.normcase(entry.name))
                    if keys is None:
                        continue
                    try:
                        stat = entry.stat()
                        fingerprint = [stat.st_size, stat.st_mtime_ns]
                    except FileNotFoundError:
                        fingerprint = None
                    for key in keys:
                        result[key] = fingerprint
        except FileNotFoundError:
            pass
    return result


def redact(value):
    message = str(value)
    for name in ("TUSHARE_TOKEN", "TS_TOKEN"):
        token = os.environ.get(name)
        if token:
            message = message.replace(token, "[已隐藏]")
    return message


def write_json_cache(path, payload, *, allow_nan=True):
    """Replace a cache atomically, with a separate temporary file per writer."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                prefix=path.name + ".", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(payload, stream, ensure_ascii=False, allow_nan=allow_nan)
        for attempt in range(6):
            try:
                temporary.replace(path)
                break
            except PermissionError as exc:
                # Windows can briefly deny replacement while another writer
                # completes a rename or a reader still has the old file open.
                if getattr(exc, "winerror", None) not in (5, 32, 33) or attempt == 5:
                    raise
                time.sleep(.01 * 2 ** attempt)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


class SecretFilter(logging.Filter):
    def filter(self, record):
        record.request_id = getattr(request_context, "request_id", "-")
        record.msg = redact(record.getMessage())
        record.args = ()
        if record.exc_info:
            record.exc_text = redact(logging.Formatter().formatException(record.exc_info))
            record.exc_info = None
        return True


def configure_logging(directory):
    logger = logging.getLogger("kline30")
    if not logger.handlers:
        Path(directory).mkdir(parents=True, exist_ok=True)
        handler = RotatingFileHandler(Path(directory) / "requests.log", maxBytes=5 * 1024 * 1024,
                                      backupCount=3, encoding="utf-8")
        handler.addFilter(SecretFilter())
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s id=%(request_id)s %(message)s"))
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        logger.propagate = False
    return logger


class NetworkGate:
    """Pace starts across both factor clients without holding any data locks."""
    def __init__(self, interval=.35, concurrency=4):
        self.interval = interval
        self.slots = threading.BoundedSemaphore(concurrency)
        self.lock = threading.Lock()
        self.last_request = 0.

    @contextmanager
    def request(self):
        with self.slots:
            with self.lock:
                delay = self.interval - (time.monotonic() - self.last_request)
                if delay > 0:
                    time.sleep(delay)
                self.last_request = time.monotonic()
            yield


class SnapshotReader:
    """Pin a SQLite WAL read lazily; publish/cache locks stay short.

    Nested reads reuse the captured snapshot and connection. A refresh invalidates
    the response at exit, even if all calculations came from an in-memory cache.
    """
    def init_reads(self):
        self._reads = threading.local()
        self._snapshot = None

    @property
    def snapshot(self):
        return getattr(self._reads, "snapshot", self._snapshot)

    @snapshot.setter
    def snapshot(self, value):
        self._snapshot = value

    @contextmanager
    def state_guard(self):
        with ExitStack() as stack:
            for lock in self.read_locks():
                stack.enter_context(lock)
            yield

    def read_locks(self):
        return (self.lock,)

    def snapshot_current(self, captured):
        return captured is not None and self._snapshot is captured and captured["year"] == self.clock().year

    def assert_current(self, captured):
        if not self.snapshot_current(captured):
            raise self.read_error("数据正在刷新或版本已变化，请等待完成后重新查询。")

    @contextmanager
    def read_snapshot(self):
        if hasattr(self._reads, "snapshot"):
            yield self._reads.snapshot
            return
        with self.state_guard():
            captured = self._snapshot
            self.assert_current(captured)
            self._reads.snapshot = captured
            self._reads.connection = None
        try:
            yield captured
            with self.state_guard():
                self.assert_current(captured)
        finally:
            connection = self._reads.connection
            if connection is not None:
                connection.close()
            del self._reads.connection
            del self._reads.snapshot

    def _read_connect(self):
        return self._connect()

    def read_connection(self):
        if not hasattr(self._reads, "snapshot"):
            raise RuntimeError("A database query must capture its snapshot first")
        if self._reads.connection is None:
            with self.state_guard():
                self.assert_current(self._reads.snapshot)
                connection = self._read_connect()
                try:
                    connection.execute("BEGIN")
                    # BEGIN alone does not pin the main database's WAL version.
                    connection.execute("SELECT value FROM meta WHERE key='identity'").fetchone()
                except BaseException:
                    connection.close()
                    raise
                self._reads.connection = connection
        return self._reads.connection

    @contextmanager
    def connection_scope(self):
        yield self.read_connection()
