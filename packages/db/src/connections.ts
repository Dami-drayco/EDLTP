import { Pool } from "pg";
import { Redis } from "ioredis";
import type { Config } from "../../shared/src/config.js";

export function connect(config: Config, mode: "development" | "test") {
  const test = mode === "test";
  const pool = new Pool({
    connectionString: test ? config.TEST_DATABASE_URL : config.DATABASE_URL,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2000,
    options: "-c jit=off",
  });
  const redis = new Redis(test ? config.TEST_REDIS_URL : config.REDIS_URL, {
    connectTimeout: 2000,
    commandTimeout: 2000,
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    retryStrategy: (attempts) => Math.min(100 * attempts, 2000),
  });
  return {
    pool,
    redis,
    close: async () => {
      redis.disconnect();
      await pool.end();
    },
  };
}
