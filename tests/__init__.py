"""Ensure single-file unittest and pytest runners can import monorepo modules."""
from pathlib import Path
import sys

_ROOT = Path(__file__).resolve().parents[1]
for _folder in ("backend", "scripts", "tests"):
    _path = str(_ROOT / _folder)
    if _path not in sys.path:
        sys.path.insert(0, _path)
