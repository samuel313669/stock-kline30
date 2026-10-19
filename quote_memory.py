"""A shared byte-budgeted LRU for reusable, local analysis inputs."""
from collections import OrderedDict
import threading


class QuoteMemory:
    def __init__(self, capacity):
        self.capacity = capacity
        self.used = self.hits = self.misses = self.evictions = 0
        self.entries = OrderedDict()
        self.lock = threading.RLock()

    def get(self, key):
        with self.lock:
            entry = self.entries.get(key)
            if entry is None:
                self.misses += 1
                return None
            self.hits += 1
            self.entries.move_to_end(key)
            return entry[0]

    def put(self, key, value, size):
        # Include conservative container/key overhead supplied by the caller.
        with self.lock:
            previous = self.entries.pop(key, None)
            if previous:
                self.used -= previous[1]
            if size > self.capacity or self.capacity == 0:
                return
            while self.used + size > self.capacity:
                _, (_, removed) = self.entries.popitem(last=False)
                self.used -= removed
                self.evictions += 1
            self.entries[key] = value, size
            self.used += size

    def clear(self):
        with self.lock:
            self.entries.clear()
            self.used = 0

    def info(self):
        with self.lock:
            return {"capacityBytes": self.capacity, "usedBytes": self.used, "entries": len(self.entries),
                    "hits": self.hits, "misses": self.misses, "evictions": self.evictions}
