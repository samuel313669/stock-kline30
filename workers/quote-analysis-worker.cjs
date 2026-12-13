"use strict";
const core = require("../frontend/quote-analysis-core.js");

function dailyBars(daily) {
  const records = Buffer.from(daily.records, "base64"), raw = new Map();
  if (records.length !== daily.recordDates.length * 32) throw new Error("日线计算记录长度不完整。");
  for (let i = 0; i < daily.recordDates.length; i++) {
    const date = daily.recordDates[i];
    if (date === null) continue;
    const offset = i * 32, o = records.readUInt32LE(offset + 4) / 100, h = records.readUInt32LE(offset + 8) / 100,
      l = records.readUInt32LE(offset + 12) / 100, c = records.readUInt32LE(offset + 16) / 100;
    const valid = l > 0 && l <= Math.min(o, c) && h >= Math.max(o, c), amount = records.readFloatLE(offset + 20);
    raw.set(date, { date, time: "15:00", o: valid ? o : null, h: valid ? h : null, l: valid ? l : null, c: valid ? c : null,
      v: valid ? records.readUInt32LE(offset + 24) : null, amount: valid && Number.isFinite(amount) && amount >= 0 ? amount : null });
  }
  if (daily.intraday) raw.set(daily.intraday.date, daily.intraday);
  const bars = [];
  for (const date of daily.dates) {
    const bar = { ...(raw.get(date) || { date, time: "15:00", o: null, h: null, l: null, c: null, v: null, amount: null }) };
    const scale = daily.adjust === "none" ? 1 : daily.scales[date];
    for (const field of ["o", "h", "l", "c"]) {
      const value = bar[field] !== null && scale ? bar[field] * scale : null;
      bar[field] = Number.isFinite(value) ? value : null;
    }
    bar.previousClose = bars.at(-1)?.c ?? null;
    bar.adjacent = bars.length > 0 && bars.at(-1).c !== null;
    bars.push(bar);
  }
  return bars;
}

function seriesBars(series) {
  const records = Buffer.from(series.records, "base64"), bars = [];
  if (records.length !== series.dates.length * 48) throw new Error("复权序列记录长度不完整。");
  const number = offset => { const value = records.readDoubleLE(offset); return Number.isFinite(value) ? value : null; };
  for (let i = 0; i < series.dates.length; i++) {
    const offset = i * 48;
    bars.push({ date: series.dates[i], time: "15:00", o: number(offset), h: number(offset + 8),
      l: number(offset + 16), c: number(offset + 24), v: number(offset + 32), amount: number(offset + 40),
      previousClose: bars.at(-1)?.c ?? null, adjacent: bars.length > 0 && bars.at(-1).c !== null });
  }
  return bars;
}

if (require.main === module) require("node:readline").createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", line => {
  try {
    const command = JSON.parse(line);
    if (command.series) command.bars = seriesBars(command.series);
    else if (command.daily) command.bars = dailyBars(command.daily);
    process.stdout.write(JSON.stringify(command.action === "catalog" ? core.catalog(command.parameters) : core.calculate(command)) + "\n");
  } catch (error) { process.stdout.write(JSON.stringify({ error: error.message }) + "\n"); }
});

module.exports = { dailyBars, seriesBars };
