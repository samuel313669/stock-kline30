'use strict';
function comparisonStatsResult(body, version = 'comparison-test') {
  const total = new Set(body.codes).size;
  if (body.analysis === 'records') return { version, algorithmVersion: 3, analysis: 'records', codes: [...body.codes], reference: body.reference,
    period: body.period, adjust: body.adjust, baselineDate: body.baselineDate ?? null, cycleContext: body.cycleContext ?? null,
    scopeTotal: total, windows: [...body.windows], series: body.timeline.map(at => ({ at, windows: body.windows.map(window => ({
      window, eligible: total, missing: 0, counts: { high: total, low: total }, rates: { high: total ? 100 : null, low: total ? 100 : null }, reasons: {}
    })) })) };
  if (body.analysis === 'transition') {
    const group = n => ({ cohortTotal: n, eligible: n, missing: 0, counts: { up: n, down: 0, flat: 0 },
      rates: { up: n ? 100 : null, down: n ? 0 : null, flat: n ? 0 : null }, reasons: {} });
    const groups = () => ({ up: group(Math.ceil(total / 2)), down: group(Math.floor(total / 2)) });
    const dateAt = days => {
      const day = new Date(body.baselineAt.slice(0, 10) + 'T00:00:00Z');
      day.setUTCDate(day.getUTCDate() + days); return day.toISOString().slice(0, 10) + ' 15:00';
    };
    return { version, algorithmVersion: 3, analysis: 'transition', codes: [...body.codes], reference: body.reference,
      period: body.period, adjust: body.adjust, baselineDate: body.baselineDate ?? null, cycleContext: body.cycleContext ?? null,
      scopeTotal: total, baselineAt: body.baselineAt, beforeDays: body.beforeDays, afterWindows: [...body.afterWindows],
      beforeAt: dateAt(-body.beforeDays), beforeGroups: { up: Math.ceil(total / 2), down: Math.floor(total / 2), flat: 0, missing: 0, reasons: {} },
      series: body.timeline.map(at => ({ at, groups: at > body.baselineAt ? groups() : null })),
      horizons: body.afterWindows.map(days => ({ days, at: dateAt(days), groups: groups() })) };
  }
  const counts = { up: total ? 1 : 0, down: Math.max(0, total - 1), flat: 0 };
  const threshold = { greater: counts.up, less: counts.down };
  const bins = Array(body.bins.length + 1).fill(0); bins[0] = total;
  const rates = group => Array.isArray(group) ? group.map(n => total ? n / total * 100 : null)
    : Object.fromEntries(Object.entries(group).map(([key, n]) => [key, total ? n / total * 100 : null]));
  return { version, algorithmVersion: 3, scopeTotal: total, metric: body.metric, period: body.period, adjust: body.adjust,
    comparisonMode: body.comparisonMode, windows: body.windows || [], thresholds: body.thresholds, bins: body.bins,
    amplitudeAlgorithm: body.amplitudeAlgorithm, series: body.timeline.map(at => ({ at,
      windows: (body.windows || [null]).map(window => ({ window, baselineAt: body.baselineAt || '2026-01-02 15:00', eligible: total,
        missing: 0, flat: 0, direction: counts, thresholds: threshold, bins, reasons: {},
        rates: { direction: rates(counts), thresholds: rates(threshold), bins: rates(bins) } })) })) };
}
module.exports = { comparisonStatsResult };
