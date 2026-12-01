import { Client } from "pg";
import { Redis } from "ioredis";
import { loadConfig } from "../packages/shared/src/config.js";

const config = loadConfig();
if (!config.POSTGRES_ADMIN_URL)
  throw new Error("Set POSTGRES_ADMIN_URL before running bootstrap");
const admin = new Client({
  connectionString: config.POSTGRES_ADMIN_URL,
  connectionTimeoutMillis: 2000,
});
const redisClients = [config.REDIS_URL, config.TEST_REDIS_URL].map(
  (url) =>
    new Redis(url, {
      lazyConnect: true,
      connectTimeout: 2000,
      commandTimeout: 2000,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    }),
);
for (const redis of redisClients)
  redis.on("error", () => {
    /* Connection errors are propagated by commands. */
  });
try {
  await admin.connect();
  const version = await admin.query<{ server_version_num: string }>(
    "SHOW server_version_num",
  );
  const major = Math.floor(Number(version.rows[0]?.server_version_num) / 10000);
  if (major !== 16 && major !== 17)
    throw new Error(`Expected PostgreSQL 16 or 17, got ${major}`);
  await Promise.all(
    redisClients.map(async (redis) => {
      if (
        (await redis.ping()) !== "PONG" ||
        !/^redis_version:7\./m.test(await redis.info("server"))
      ) {
        throw new Error("Expected a reachable Redis 7 server");
      }
    }),
  );
  for (const [name, url] of [
    ["dispatch", config.DATABASE_URL],
    ["dispatch_test", config.TEST_DATABASE_URL],
  ] as const) {
    const target = new URL(url);
    const role = decodeURIComponent(target.username);
    const password = decodeURIComponent(target.password);
    if (!role || !password)
      throw new Error(`Configure an explicit role and password for ${name}`);
    const roleIdent = '"' + role.replaceAll('"', '""') + '"';
    const exists = await admin.query(
      "SELECT 1 FROM pg_roles WHERE rolname = $1",
      [role],
    );
    if (!exists.rowCount) {
      const result = await admin.query<{ statement: string }>(
        "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', $1::text, $2::text) AS statement",
        [role, password],
      );
      const statement = result.rows[0]?.statement;
      if (!statement) throw new Error("Could not format the application role");
      await admin.query(statement);
    }
    const database = await admin.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [name],
    );
    if (!database.rowCount)
      await admin.query(`CREATE DATABASE ${name} OWNER ${roleIdent}`);
    const databaseAdmin = new URL(config.POSTGRES_ADMIN_URL);
    databaseAdmin.pathname = "/" + name;
    const databaseClient = new Client({
      connectionString: databaseAdmin.toString(),
      connectionTimeoutMillis: 2000,
    });
    await databaseClient.connect();
    try {
      await databaseClient.query("CREATE EXTENSION IF NOT EXISTS postgis");
      await databaseClient.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
    } finally {
      await databaseClient.end();
    }
    const app = new Client({
      connectionString: url,
      connectionTimeoutMillis: 2000,
    });
    await app.connect();
    try {
      await app.query("SELECT 1");
    } finally {
      await app.end();
    }
    console.log(JSON.stringify({ database: name, status: "ready" }));
  }
} finally {
  for (const redis of redisClients) redis.disconnect();
  await admin.end();
}
