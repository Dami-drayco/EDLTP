import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { arch, platform, release } from "node:os";
import { z } from "zod";
import { connect } from "../packages/db/src/connections.js";
import { loadConfig } from "../packages/shared/src/config.js";

const root = ".verification";
const resultsFile = `${root}/load.jsonl`;
const testsFile = `${root}/tests.json`;
const testOutput = `${root}/tests.stdout`;
mkdirSync(root, { recursive: true });
const args = process.argv.slice(2);
const reuse = args.includes("--reuse-load");
const reuseTests = args.includes("--reuse-tests");
const loadSchema = z.object({
  seed: z.number().int(),
  chaos: z.boolean(),
  responders: z.number().int(),
  incidents: z.number().int(),
  locationSamples: z.number(),
  locationsPerSecond: z.number(),
  durationMs: z.number(),
  latencyMs: z.object({
    p50: z.number().nullable(),
    p95: z.number().nullable(),
    p99: z.number().nullable(),
  }),
  offlineReassignmentMs: z.array(z.number()),
  violations: z.array(z.string()),
  declines: z.number(),
  timeouts: z.number(),
  reassignments: z.number(),
  offlineRecoveries: z.number(),
});
const testSchema = z.object({
  numPassedTests: z.number(),
  numFailedTests: z.number(),
  numTotalTests: z.number(),
  testResults: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      assertionResults: z.array(
        z.object({ fullName: z.string(), status: z.string() }),
      ),
    }),
  ),
});

const passed = reuseTests
  ? undefined
  : spawnSync(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        "--reporter=json",
        "--outputFile=" + testsFile,
        "--disableConsoleIntercept",
      ],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
    );
if (passed) {
  writeFileSync(testOutput, (passed.stdout ?? "") + (passed.stderr ?? ""));
  if (passed.status !== 0) console.error(readFileSync(testOutput, "utf8"));
}
const loadResult =
  (passed?.status === 0 || reuseTests) && !reuse
    ? spawnSync("pnpm", ["verify:load"], { stdio: "inherit" })
    : undefined;
const suites = testSchema.parse(JSON.parse(readFileSync(testsFile, "utf8")));
const runs = existsSync(resultsFile)
  ? readFileSync(resultsFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => loadSchema.parse(JSON.parse(line)))
  : [];
const database = connect(loadConfig(), "test");
let dbVersion: string | undefined, redisVersion: string | undefined;
try {
  const { rows } = await database.pool.query<{
    postgres: string;
    postgis: string;
  }>(
    "SELECT current_setting('server_version') AS postgres,postgis_lib_version() AS postgis",
  );
  dbVersion = rows[0] && `${rows[0].postgres}, PostGIS ${rows[0].postgis}`;
  redisVersion = /^redis_version:([^\r\n]+)/m.exec(
    await database.redis.info("server"),
  )?.[1];
} finally {
  await database.close();
}
const unique = new Set(runs.map((run) => `${run.seed}:${run.chaos}`));
const failures = runs.filter(
  (run) =>
    run.violations.length ||
    run.responders !== 200 ||
    run.incidents !== 50 ||
    (run.latencyMs.p95 ?? Infinity) >= 2000 ||
    (run.chaos &&
      (!run.offlineReassignmentMs.length ||
        run.offlineReassignmentMs.some((ms) => ms > 60000))),
);
const loadPassed =
  unique.size === 20 && runs.length === 20 && failures.length === 0;
const testsPassed =
  (reuseTests || passed?.status === 0) &&
  suites.numFailedTests === 0 &&
  suites.numPassedTests === suites.numTotalTests;
const evidence = suites.testResults.flatMap((suite) => suite.assertionResults);
const race = evidence.filter((entry) =>
  /^[a-f]: 100 iterations/.test(entry.fullName),
);
const rbac = evidence.filter((entry) =>
  entry.fullName.startsWith("RBAC matrix:"),
);
const replay = evidence.find((entry) =>
  entry.fullName.includes("without any gaps and drops duplicate"),
);
const timing = readFileSync(testOutput, "utf8")
  .split("\n")
  .find((line) => line.includes('"scenario":"default-offline-deadline"'))
  ?.trim();
const delivery = readFileSync(testOutput, "utf8")
  .split("\n")
  .find((line) => line.includes('"scenario":"requester-live-delivery"'))
  ?.trim();
const ms = (value: number | null) => (value === null ? "—" : value.toFixed(1));
const lines = [
  "# Verification report",
  "",
  `Generated from native-service test output on ${new Date().toISOString()}.`,
  `Platform ${platform()} ${release()} (${arch()}). Node ${process.version}. PostgreSQL ${dbVersion ?? "unknown"}. Redis ${redisVersion ?? "unknown"}.`,
  "",
  `Full suite **${testsPassed ? "passed" : "failed"}** with ${suites.numPassedTests} passed and ${suites.numFailedTests} failed of ${suites.numTotalTests} tests.`,
  `Load matrix **${loadPassed ? "passed" : "incomplete or failed"}** with ${unique.size} distinct seed/mode pairs and ${failures.length} failing runs.`,
  "",
  "## Test suites",
  "",
  "| Suite | Passed | Failed | Result |",
  "| --- | ---: | ---: | --- |",
  ...suites.testResults.map(
    (suite) =>
      `| ${suite.name.split("/").at(-1)} | ${suite.assertionResults.filter((x) => x.status === "passed").length} | ${suite.assertionResults.filter((x) => x.status === "failed").length} | ${suite.status} |`,
  ),
  "",
  "## Correctness evidence",
  "",
  ...race.map((entry) => `- ${entry.fullName} · ${entry.status}`),
  `- RBAC matrix · ${rbac.filter((row) => row.status === "passed").length} of ${rbac.length} role/resource cells passed.`,
  `- WebSocket replay · ${replay?.status === "passed" ? "0 gaps and 0 duplicates across the forced reconnect trace." : "Unverified."}`,
  ...(timing ? [`- Default offline timing trace · \`${timing}\``] : []),
  ...(delivery ? [`- Requester browser delivery trace · \`${delivery}\``] : []),
  "",
  "## Load results",
  "",
  "Each row uses 200 responders, 50 burst incidents, real WebSocket positions every three seconds, and the same offline threshold. Movement uses the simulator’s 4× setting. Decision latency measures incident creation to first offer or unmatched decision.",
  "",
  "| Seed | Mode | p50 ms | p95 ms | p99 ms | GPS frames/s | Declines | Timeouts | Rematches | Offline replacement ms | Invariant violations |",
  "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |",
  ...runs.map(
    (run) =>
      `| ${run.seed} | ${run.chaos ? "Chaos" : "Normal"} | ${ms(run.latencyMs.p50)} | ${ms(run.latencyMs.p95)} | ${ms(run.latencyMs.p99)} | ${run.locationsPerSecond.toFixed(1)} | ${run.declines} | ${run.timeouts} | ${run.reassignments} | ${run.offlineReassignmentMs.join(", ") || "—"} | ${run.violations.length} |`,
  ),
  ...failures.flatMap((run) => [
    "",
    `Seed ${run.seed} (${run.chaos ? "chaos" : "normal"}) failures: ${run.violations.join("; ") || "metric requirement not met"}`,
  ]),
  "",
  "Repeat with `pnpm verify:report`. The runner uses only the isolated test database and Redis DB 1.",
  "",
];
writeFileSync("docs/test-report.md", lines.join("\n"));
if (
  !testsPassed ||
  !loadPassed ||
  race.length !== 6 ||
  rbac.length !== 44 ||
  (loadResult && loadResult.status !== 0)
)
  process.exitCode = 1;
