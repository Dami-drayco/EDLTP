import { Pool } from "pg";
import { Redis } from "ioredis";
import type { Config } from "../../shared/src/config.js";

function createMockRedis(db = 0) {
  const store = new Map<string, string>();
  const noop = async () => 0;
  return {
    options: { db },
    on: () => undefined,
    ping: async () => "PONG",
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => {
      store.set(k, v);
      return "OK";
    },
    getdel: async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    },
    del: async (k: string) => (store.delete(k) ? 1 : 0),
    incr: async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    },
    hgetall: async () => ({}),
    eval: async () => 1,
    publish: noop,
    subscribe: noop,
    pipeline: () => ({
      eval: () => undefined,
      exec: async () => [],
    }),
    flushdb: async () => {
      store.clear();
      return "OK";
    },
    info: async () => "redis_version:7.4.0\n",
    disconnect: () => undefined,
  } as unknown as Redis;
}

function createMockPool() {
  const client = {
    query: async () => ({ rows: [], rowCount: 0 }),
    release: () => undefined,
  };
  return {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => client,
    end: async () => undefined,
  } as unknown as Pool;
}

export function connect(config: Config, mode: "development" | "test") {
  const test = mode === "test";
  const hasRealDb = Boolean(
    process.env.DATABASE_URL || process.env.TEST_DATABASE_URL,
  );
  if (!hasRealDb) {
    return {
      pool: createMockPool(),
      redis: createMockRedis(test ? 1 : 0),
      close: async () => undefined,
    };
  }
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
