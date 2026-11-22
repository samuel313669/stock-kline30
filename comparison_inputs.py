"""Byte-bounded, process-local inputs for comparison distributions."""
from collections import OrderedDict
from dataclasses import dataclass
import sys
import threading


@dataclass
class LoadedComparisonInput:
    key: tuple
    instrument: object
    error: str
    entry: dict | None
    cached: bool
    load_seconds: float
    factor_seconds: float
    factor_files: dict
    synthetic_signature: str | None = None


def retained_size(value):
    """Count retained Python objects once, including Decimal trees and aliases."""
    seen = set()

    def size(item):
        identity = id(item)
        if identity in seen:
            return 0
        seen.add(identity)
        total = sys.getsizeof(item)
        if isinstance(item, dict):
            total += sum(size(key) + size(child) for key, child in item.items())
        elif isinstance(item, (list, tuple, set, frozenset)):
            total += sum(size(child) for child in item)
        elif hasattr(item, "__dict__"):
            total += size(vars(item))
        return total

    return size(value)


class ComparisonInputCache:
    def __init__(self, budget=128 * 1024 * 1024):
        self.budget = budget
        self.bytes = 0
        self.entries = OrderedDict()
        self.lock = threading.Lock()

    def get(self, key, signature):
        with self.lock:
            saved = self.entries.get(key)
            if saved is None:
                return None
            entry, cost = saved
            if entry["signature"] != signature:
                del self.entries[key]
                self.bytes -= cost
                return None
            self.entries.move_to_end(key)
            return entry

    def put(self, key, entry):
        cost = retained_size((key, entry))
        with self.lock:
            previous = self.entries.pop(key, None)
            if previous:
                self.bytes -= previous[1]
            if cost > self.budget:
                return
            while self.entries and self.bytes + cost > self.budget:
                _, (_, removed) = self.entries.popitem(last=False)
                self.bytes -= removed
            self.entries[key] = (entry, cost)
            self.bytes += cost

    def invalidate(self, keys):
        with self.lock:
            for key in list(self.entries):
                if key[0] in keys:
                    _, cost = self.entries.pop(key)
                    self.bytes -= cost
