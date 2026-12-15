import { readFile, readdir } from "node:fs/promises";
import { Client } from "pg";
import type { Config } from "../../shared/src/config.js";

export function administrator(
  config: Config,
  database: "postgres" | "dispatch" | "dispatch_test",
) {
  if (!config.POSTGRES_ADMIN_URL)
    throw new Error("Set POSTGRES_ADMIN_URL to manage databases");
  const url = new URL(config.POSTGRES_ADMIN_URL);
  url.pathname = "/" + database;
  return new Client({
    connectionString: url.href,
    connectionTimeoutMillis: 2000,
  });
}

export async function migrate(
  config: Config,
  database: "dispatch" | "dispatch_test",
) {
  const credentials = new URL(
    database === "dispatch" ? config.DATABASE_URL : config.TEST_DATABASE_URL,
  );
  const role = decodeURIComponent(credentials.username);
  if (!role) throw new Error("An application role is required");
  const roleIdentifier = '"' + role.replaceAll('"', '""') + '"';
  const client = administrator(config, database);
  const folder = new URL("../migrations/", import.meta.url);
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(842601)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)",
    );
    for (const file of (await readdir(folder))
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      const applied = await client.query(
        "SELECT 1 FROM schema_migrations WHERE name=$1",
        [file],
      );
      if (applied.rowCount) continue;
      await client.query(await readFile(new URL(file, folder), "utf8"));
      await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [
        file,
      ]);
    }
    await client.query(`GRANT USAGE ON SCHEMA public TO ${roleIdentifier}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON
      users, incident_types, responders, incidents, assignments, incident_events,
      sms_outbox, location_breadcrumbs, refresh_tokens, offer_idempotency, channel_cursors, channel_events,
      nigeria_states, nigeria_lgas, hospitals, call_logs TO ${roleIdentifier}`);
    await client.query(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${roleIdentifier}`,
    );
    await client.query(
      `GRANT SELECT, INSERT ON audit_log TO ${roleIdentifier}`,
    );
    await client.query(
      `REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM ${roleIdentifier}, PUBLIC`,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}
