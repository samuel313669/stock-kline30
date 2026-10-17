"use strict";
const core = require("./quote-analysis-core.js");
require("node:readline").createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", line => {
  try {
    const command = JSON.parse(line);
    process.stdout.write(JSON.stringify(command.action === "catalog" ? core.catalog(command.parameters) : core.calculate(command)) + "\n");
  } catch (error) { process.stdout.write(JSON.stringify({ error: error.message }) + "\n"); }
});
