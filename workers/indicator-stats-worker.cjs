/* One JSON line in, one JSON line out. Never load browser code or credentials. */
"use strict";
const core = require("../frontend/indicator-stats-core.js");
const readline = require("node:readline");
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  try {
    const command = JSON.parse(line);
    if (command.action === "catalog") {
      process.stdout.write(JSON.stringify(core.catalog(command.parameters, command.period, command.lookbacks)) + "\n");
      return;
    }
    const result = core.calculate(command);
    result.states = Object.fromEntries(Object.entries(result.states).map(([id, values]) => {
      const bytes = Buffer.alloc(values.length * 2);
      values.forEach((value, index) => bytes.writeUInt16LE(value, index * 2));
      return [id, bytes.toString("base64")];
    }));
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: error.message }) + "\n");
  }
});
