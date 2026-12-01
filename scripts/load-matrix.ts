import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "../packages/shared/src/config.js";
import { parseOptions } from "../tools/simulator/src/options.js";
import { isolatedRun } from "../tools/simulator/src/test-stack.js";

const config = loadConfig();
const file = process.env.EDLTP_LOAD_RESULTS ?? ".verification/load.jsonl";
mkdirSync(dirname(file), { recursive: true });
const previous =
  process.env.EDLTP_RESUME === "1"
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { seed: number; chaos: boolean })
    : [];
if (process.env.EDLTP_RESUME !== "1") writeFileSync(file, "");
matrix: for (const mode of ["off", "on"] as const)
  for (let seed = 1; seed <= 10; seed++) {
    const chaos = mode === "on";
    if (previous.some((row) => row.seed === seed && row.chaos === chaos))
      continue;
    const result = await isolatedRun(
      config,
      parseOptions([
        "--responders",
        "200",
        "--incidents",
        "50",
        "--burst",
        "--speed",
        "4x",
        "--seed",
        String(seed),
        "--chaos",
        mode,
      ]),
    );
    appendFileSync(file, JSON.stringify(result) + "\n");
    console.log(JSON.stringify(result));
    if (
      result.violations.length ||
      (result.latencyMs.p95 ?? Infinity) >= 2000 ||
      (chaos &&
        (!result.offlineReassignmentMs.length ||
          result.offlineReassignmentMs.some((ms) => ms > 60000)))
    ) {
      process.exitCode = 1;
      break matrix;
    }
  }
