"""Canonical repository directory paths for the kline30 monorepo."""
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
ROOT = BACKEND_DIR.parent
FRONTEND_DIR = ROOT / "frontend"
WORKERS_DIR = ROOT / "workers"
CACHE_DIR = ROOT / ".cache"
DATA_DIR = ROOT / ".data"
