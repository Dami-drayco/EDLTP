import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
const integer = z.coerce.number().int().positive();
const port = integer.max(65535);
const serviceUrl = (protocols: string[], path: string) =>
  z.url().refine(
    (value) => {
      const url = new URL(value);
      return protocols.includes(url.protocol) && url.pathname === path;
    },
    `Expected ${protocols.join(" or ")} URL with path ${path}`,
  );
const schemas = z
  .object({
    DATABASE_URL: serviceUrl(["postgresql:", "postgres:"], "/dispatch"),
    TEST_DATABASE_URL: serviceUrl(
      ["postgresql:", "postgres:"],
      "/dispatch_test",
    ),
    POSTGRES_ADMIN_URL: serviceUrl(
      ["postgresql:", "postgres:"],
      "/postgres",
    ).optional(),
    REDIS_URL: serviceUrl(["redis:", "rediss:"], "/0"),
    TEST_REDIS_URL: serviceUrl(["redis:", "rediss:"], "/1"),
    DEMO_PASSWORD: z.string().min(12),
    JWT_SECRET: z.string().min(32),
    SMS_SIGNING_SECRET: z.string().min(32),
    OFFER_TIMEOUT_SECONDS: integer.default(20),
    HEARTBEAT_INTERVAL_SECONDS: integer.default(5),
    HEARTBEAT_DEGRADED_SECONDS: integer.default(15),
    HEARTBEAT_CHECK_IN_SECONDS: integer.default(30),
    HEARTBEAT_OFFLINE_SECONDS: integer.default(55),
    WATCHDOG_INTERVAL_SECONDS: integer.default(2),
    MATCH_CONCURRENCY: integer.default(8),
    HOST: z.string().min(1).default("127.0.0.1"),
    API_PORT: port.default(3100),
    GATEWAY_PORT: port.default(3101),
    SMS_SIM_PORT: port.default(3102),
    WORKER_PORT: port.default(3103),
    WEB_PORT: port.default(5173),
  })
  .refine(
    ({
      HEARTBEAT_INTERVAL_SECONDS: ping,
      HEARTBEAT_DEGRADED_SECONDS: degraded,
      HEARTBEAT_CHECK_IN_SECONDS: checkIn,
      HEARTBEAT_OFFLINE_SECONDS: offline,
    }) => ping < degraded && degraded < checkIn && checkIn < offline,
    "Heartbeat thresholds must increase",
  );

export function parseConfig(env: NodeJS.ProcessEnv) {
  return schemas.parse(env);
}

export function loadConfig() {
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  return parseConfig(process.env);
}

export type Config = ReturnType<typeof loadConfig>;
