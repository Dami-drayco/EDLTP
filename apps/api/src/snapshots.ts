import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { transaction } from "../../../packages/db/src/transaction.js";
import { audit } from "../../../packages/db/src/audit.js";
import { allowRole, authenticate, requireResource } from "./auth/guards.js";

export function registerSnapshots(
  app: FastifyInstance,
  pool: Pool,
  secret: string,
) {
  app.get("/snapshots/dispatch", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "dispatcher", "admin");
    return transaction(pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const cursor = await client.query<{ last_seq: number }>(
        "SELECT last_seq FROM channel_cursors WHERE channel='dispatch:all'",
      );
      const incidents =
        await client.query(`SELECT id,type_code,severity,status,event_seq,created_at,updated_at,
        ST_Y(location::geometry) AS lat,ST_X(location::geometry) AS lng FROM incidents
        WHERE status NOT IN ('resolved','cancelled') ORDER BY severity DESC,created_at`);
      const responders =
        await client.query(`SELECT id,unit_code,kind,status,conn_state,version,
        ST_Y(location::geometry) AS lat,ST_X(location::geometry) AS lng FROM responders ORDER BY unit_code`);
      await audit(client, {
        actor,
        action: "dispatch.snapshot",
        entity: "dispatch",
        id: actor.id,
        correlationId: request.id,
        ip: request.ip,
      });
      return {
        asOfSeq: cursor.rows[0]?.last_seq ?? 0,
        incidents: incidents.rows,
        responders: responders.rows,
      };
    });
  });
  app.get("/snapshots/responder", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "responder");
    return transaction(pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const unit = await client.query<{
        id: string;
        status: string;
        unit_code: string;
      }>("SELECT id,status,unit_code FROM responders WHERE user_id=$1", [
        actor.id,
      ]);
      const responder = requireResource(unit.rows[0], true);
      const cursor = await client.query<{ last_seq: number }>(
        "SELECT last_seq FROM channel_cursors WHERE channel=$1",
        [`responder:${responder.id}`],
      );
      const assigned = await client.query(
        `SELECT a.id,a.incident_id,a.status,a.distance_m,a.expires_at,i.type_code
        FROM assignments a JOIN incidents i ON i.current_assignment_id=a.id
        WHERE a.responder_id=$1 AND a.status IN ('offered','accepted','en_route','on_scene')`,
        [responder.id],
      );
      return {
        asOfSeq: cursor.rows[0]?.last_seq ?? 0,
        responder,
        assignment: assigned.rows[0] ?? null,
      };
    });
  });
}
