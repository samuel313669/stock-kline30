(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.SearchUtils = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const normalizeSearch = text => String(text ?? "").normalize("NFKC").toLowerCase().replaceAll("ü", "v").replace(/[\s'’\-]+/g, "");
  const queries = new Map();
  function queryMasks(query) {
    if (queries.has(query)) return queries.get(query);
    const masks = new Map();
    let bit = 1n;
    for (const character of query) {
      masks.set(character, (masks.get(character) || 0n) | bit);
      bit <<= 1n;
    }
    const result = { masks, complete: bit >> 1n };
    if (queries.size >= 256) queries.delete(queries.keys().next().value);
    queries.set(query, result);
    return result;
  }

  function matchesPinyin(sources, query) {
    if (!query) return true;
    if (!/^[a-z0-9]+$/.test(query)) return false;
    // Each bit is a matched query prefix. BigInt also handles long queries;
    // alternatives merge only after a whole syllable, never within a reading.
    const { masks, complete } = queryMasks(query);
    for (const source of sources || []) {
      for (const initials of [false, true]) {
        let state = 0n;
        for (const readings of source) {
          let nextState = 0n;
          for (const reading of readings) {
            let candidate = state;
            for (const character of initials ? reading.slice(0, 1) : reading) {
              candidate = ((candidate << 1n) | 1n) & (masks.get(character) || 0n);
              if (candidate & complete) return true;
            }
            nextState |= candidate;
          }
          state = nextState;
        }
      }
    }
    return false;
  }

  // Normalize the query once before filtering a catalogue. Callers select their
  // existing text fields to preserve each picker's scope.
  function matchesSearch(item, query, fields = ["name", "code", "aliases", "searchKeys"]) {
    return !query || fields.some(field => {
      const value = item[field];
      return (Array.isArray(value) ? value : [value]).some(text => text != null && normalizeSearch(text).includes(query));
    }) || matchesPinyin(item.searchPinyin, query);
  }

  return { normalizeSearch, matchesPinyin, matchesSearch };
});
