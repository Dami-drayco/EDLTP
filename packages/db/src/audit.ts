import type { PoolClient } from "pg";
import type { Actor } from "../../shared/src/auth.js";

export async function audit(
  client: PoolClient,
  entry: {
    actor?: Actor;
    action: string;
    entity: string;
    id: string;
    correlationId: string;
    ip?: string;
    before?: unknown;
    after?: unknown;
  },
) {
  await client.query(
    `INSERT INTO audit_log (actor_id, actor_role, action, entity_type, entity_id, before, after, ip, correlation_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      entry.actor?.id,
      entry.actor?.role,
      entry.action,
      entry.entity,
      entry.id,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.ip,
      entry.correlationId,
    ],
  );
}
