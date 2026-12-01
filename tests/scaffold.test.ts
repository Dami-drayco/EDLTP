import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../packages/shared/src/config.js";
import { createService } from "../packages/shared/src/service.js";

const example = Object.fromEntries(
  readFileSync(".env.example", "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const split = line.indexOf("=");
      return [line.slice(0, split), line.slice(split + 1)];
    }),
);

describe("configuration", () => {
  it("accepts the documented environment and thresholds", () => {
    expect(parseConfig(example).OFFER_TIMEOUT_SECONDS).toBe(20);
  });
  it("rejects using dev data for tests", () => {
    expect(() =>
      parseConfig({ ...example, TEST_DATABASE_URL: example.DATABASE_URL }),
    ).toThrow();
    expect(() =>
      parseConfig({ ...example, TEST_REDIS_URL: example.REDIS_URL }),
    ).toThrow();
  });
  it("rejects invalid secrets and heartbeat ordering", () => {
    expect(() => parseConfig({ ...example, JWT_SECRET: "short" })).toThrow();
    expect(() =>
      parseConfig({ ...example, HEARTBEAT_CHECK_IN_SECONDS: "5" }),
    ).toThrow();
  });
});

describe.each(["api", "gateway", "worker", "sms-sim"])("%s service", (name) => {
  let app: ReturnType<typeof createService>;
  beforeAll(() => {
    app = createService(name, loadConfig(), "test");
  });
  afterAll(async () => {
    await app.close();
  });
  it("returns correlation IDs and checks real test database and Redis", async () => {
    const live = await app.inject("/healthz");
    expect(live.json()).toEqual({ status: "ok", service: name });
    expect(live.headers["x-correlation-id"]).toMatch(/^[0-9a-f-]{36}$/);
    const ready = await app.inject("/readyz");
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: "ready", service: name });
  });
});
