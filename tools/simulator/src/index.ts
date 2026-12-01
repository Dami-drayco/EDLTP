import { loadConfig } from "../../../packages/shared/src/config.js";
import { connect } from "../../../packages/db/src/connections.js";
import { parseOptions } from "./options.js";
import { runSimulation } from "./run.js";

const config = loadConfig();
const options = parseOptions(process.argv.slice(2));
const db = connect(config, "development");
try {
  const report = await runSimulation(config, db.pool, options, {
    http: `http://127.0.0.1:${config.API_PORT}`,
    ws: `ws://127.0.0.1:${config.GATEWAY_PORT}/ws`,
  });
  console.log(
    `Seed ${report.seed} · ${report.incidents} incidents · ${report.violations.length} violations · p95 ${report.latencyMs.p95?.toFixed(1) ?? "unknown"} ms`,
  );
  console.log(JSON.stringify(report));
  if (
    report.violations.length ||
    (report.latencyMs.p95 ?? Infinity) >= 2000 ||
    report.offlineReassignmentMs.some((ms) => ms > 60000)
  )
    process.exitCode = 1;
} finally {
  await db.close();
}
