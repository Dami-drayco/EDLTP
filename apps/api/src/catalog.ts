import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { allowRole, authenticate } from "./auth/guards.js";

export function registerCatalog(
  app: FastifyInstance,
  pool: Pool,
  secret: string,
) {
  app.get("/incident-types", async (request) => {
    await authenticate(request, secret);
    const { rows } = await pool.query(
      "SELECT code,label,default_severity FROM incident_types ORDER BY code",
    );
    return { types: rows };
  });
  app.get("/incidents/mine", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "requester");
    const { rows } = await pool.query(
      `SELECT id,type_code,status,severity,event_seq,created_at
      FROM incidents WHERE requester_id=$1 ORDER BY (status IN ('resolved','cancelled')),created_at DESC LIMIT 25`,
      [actor.id],
    );
    return { incidents: rows };
  });
}
