import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
const integer = z.coerce.number().int().positive();
const port = integer.max(65535);
const serviceUrl = (protocols: string[], path: string) =>
  z.url().refine(
    (value) => {
      try {
        const url = new URL(value);
        return protocols.includes(url.protocol) && url.pathname === path;
      } catch {
        return false;
      }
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
    // WebRTC ICE: STUN always; TURN optional (needed on strict NATs).
    STUN_URLS: z.string().default("stun:stun.l.google.com:19302"),
    TURN_URL: z.string().optional(),
    TURN_USERNAME: z.string().optional(),
    TURN_CREDENTIAL: z.string().optional(),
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

const defaults: Record<string, string> = {
  DATABASE_URL: "postgresql://edltp:edltp@127.0.0.1:5432/dispatch",
  TEST_DATABASE_URL: "postgresql://edltp:edltp@127.0.0.1:5432/dispatch_test",
  REDIS_URL: "redis://127.0.0.1:6379/0",
  TEST_REDIS_URL: "redis://127.0.0.1:6379/1",
  DEMO_PASSWORD: "example-demo-only",
  JWT_SECRET: "edltp-local-simulation-jwt-secret-32chars",
  SMS_SIGNING_SECRET: "edltp-local-simulation-sms-secret-32chars",
  HOST: "0.0.0.0",
  API_PORT: "3000",
  GATEWAY_PORT: "3000",
  SMS_SIM_PORT: "3000",
  WORKER_PORT: "3000",
  WEB_PORT: "3000",
};

export function parseConfig(env: NodeJS.ProcessEnv) {
  return schemas.parse(env);
}

export function loadConfig() {
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const merged: NodeJS.ProcessEnv = { ...defaults };
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && v !== "") merged[k] = v;
  }
  return parseConfig(merged);
}

export type Config = ReturnType<typeof loadConfig>;

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** ICE servers for voice calls: configured STUN, plus TURN when set. */
export function iceServers(config: Config): IceServer[] {
  const stun = config.STUN_URLS.split(",").map((u) => u.trim()).filter(Boolean);
  const servers: IceServer[] = stun.length ? [{ urls: stun }] : [];
  if (config.TURN_URL) {
    servers.push({
      urls: config.TURN_URL.split(",").map((u) => u.trim()).filter(Boolean),
      ...(config.TURN_USERNAME ? { username: config.TURN_USERNAME } : {}),
      ...(config.TURN_CREDENTIAL ? { credential: config.TURN_CREDENTIAL } : {}),
    });
  }
  return servers;
}
