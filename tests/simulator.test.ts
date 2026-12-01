import { expect, it } from "vitest";
import { loadConfig } from "../packages/shared/src/config.js";
import { parseOptions, random } from "../tools/simulator/src/options.js";
import { isolatedRun } from "../tools/simulator/src/test-stack.js";
import { percentile } from "../tools/simulator/src/report.js";

it("parses required CLI flags and deterministically generates random input", () => {
  const parsed = parseOptions([
    "--responders",
    "200",
    "--incidents",
    "50",
    "--city",
    "lagos",
    "--speed",
    "2x",
    "--seed",
    "1",
    "--chaos",
    "on",
    "--burst",
  ]);
  expect(parsed).toMatchObject({
    responders: 200,
    incidents: 50,
    seed: 1,
    city: "lagos",
    speed: 2,
    chaos: true,
    burst: true,
  });
  const a = random(42),
    b = random(42);
  expect(Array.from({ length: 10 }, a)).toEqual(Array.from({ length: 10 }, b));
  expect(percentile([3, 1, 2, 99], 0.95)).toBe(99);
});
it("drives the real stack and checks terminal states, assignments and sequence integrity", async () => {
  const options = parseOptions([
    "--responders",
    "12",
    "--incidents",
    "5",
    "--seed",
    "1",
    "--speed",
    "4x",
    "--burst",
  ]);
  const report = await isolatedRun(loadConfig(), options);
  expect(report.incidents).toBe(5);
  expect(report.responders).toBe(12);
  expect(report.violations).toEqual([]);
  expect(report.latencyMs.p95).toBeLessThan(2000);
}, 75000);
