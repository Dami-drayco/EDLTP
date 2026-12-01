import { loadConfig } from "../packages/shared/src/config.js";
import { parseOptions } from "../tools/simulator/src/options.js";
import { isolatedRun } from "../tools/simulator/src/test-stack.js";

const report = await isolatedRun(
  loadConfig(),
  parseOptions(process.argv.slice(2)),
);
console.log(JSON.stringify(report));
if (
  report.violations.length ||
  (report.latencyMs.p95 ?? Infinity) >= 2000 ||
  report.offlineReassignmentMs.some((ms) => ms > 60000)
)
  process.exitCode = 1;
