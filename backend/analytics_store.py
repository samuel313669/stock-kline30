"""Shared DuckDB analytical replica helpers (100% offline, no extensions)."""
from contextlib import contextmanager
import os
from pathlib import Path
import threading
import uuid

import numpy as np

try:
    import duckdb
    HAS_DUCKDB = True
    DUCKDB_VERSION = duckdb.__version__
except ImportError:
    duckdb = None
    HAS_DUCKDB = False
    DUCKDB_VERSION = None

_CONNECT_LOCK = threading.Lock()
_DUCKDB_CONFIG = {"threads": min(4, os.cpu_count() or 2)}
_VALID_ENGINES = ("duckdb", "sqlite")


def resolve_engine(engine=None):
    """Resolve analytical query engine: 'duckdb' when available, else 'sqlite'."""
    if engine is not None:
        selected = str(engine).strip().lower()
    else:
        selected = os.environ.get("KLINE30_ANALYTICS_ENGINE", "").strip().lower()
    if selected and selected not in _VALID_ENGINES:
        raise ValueError(f"Unsupported analytics engine: {selected!r} (expected 'duckdb' or 'sqlite')")
    if selected == "sqlite":
        return "sqlite"
    if not HAS_DUCKDB:
        return "sqlite"
    return "duckdb"


def connect_duckdb(path):
    """Open a DuckDB connection with consistent in-process configuration."""
    if not HAS_DUCKDB:
        raise RuntimeError("duckdb is not installed")
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with _CONNECT_LOCK:
        return duckdb.connect(str(target), config=_DUCKDB_CONFIG)


def remove_duckdb_files(path):
    """Remove a DuckDB database file and its sidecar WAL/tmp files if present."""
    base = Path(path)
    for candidate in (base, Path(str(base) + ".wal"), Path(str(base) + ".tmp")):
        candidate.unlink(missing_ok=True)


def bulk_insert_columns(conn, table, column_map):
    """Insert a non-empty dict of {column: numpy array} into a DuckDB table."""
    if not column_map:
        return
    cols = ", ".join(column_map.keys())
    view_name = f"_ingest_{uuid.uuid4().hex}"
    conn.register(view_name, column_map)
    try:
        conn.execute(f"INSERT INTO {table} ({cols}) SELECT {cols} FROM {view_name}")
    finally:
        conn.unregister(view_name)


@contextmanager
def register_temp_view(conn, prefix, column_map):
    """Temporarily register a NumPy columnar dict as a DuckDB view."""
    view_name = f"_{prefix}_{uuid.uuid4().hex}"
    conn.register(view_name, column_map)
    try:
        yield view_name
    finally:
        conn.unregister(view_name)


def np_strings(values):
    """Convert a sequence of strings to a NumPy object array cleanly."""
    return np.array(values, dtype=object)
