import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "../../../packages/db/src/transaction.js";
import { audit } from "../../../packages/db/src/audit.js";
import {
  allowRole,
  ApiError,
  authenticate,
  requireResource,
} from "./auth/guards.js";

export function registerResponders(
  app: FastifyInstance,
  pool: Pool,
  secret: string,
) {
  app.put("/responders/me/availability", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "responder");
    const { available } = z
      .object({ available: z.boolean() })
      .parse(request.body);
    const target = available ? "available" : "offline";
    return transaction(pool, async (client) => {
      const { rows } = await client.query<{
        id: string;
        status: string;
        version: number;
      }>(
        "SELECT id,status,version FROM responders WHERE user_id=$1 FOR UPDATE",
        [actor.id],
      );
      const unit = requireResource(rows[0], true);
      if (unit.status === target) return unit;
      const updated = await client.query<{
        id: string;
        status: string;
        version: number;
      }>(
        `UPDATE responders SET status=$2, version=version+1
         WHERE id=$1 AND status IN ('available','offline') RETURNING id,status,version`,
        [unit.id, target],
      );
      const state = updated.rows[0];
      if (!state)
        throw new ApiError(
          409,
          "UNIT_ON_ASSIGNMENT",
          "Cannot change availability during an assignment",
        );
      await audit(client, {
        actor,
        action: "responder.availability",
        entity: "responder",
        id: unit.id,
        before: unit,
        after: state,
        correlationId: request.id,
      });
      return state;
    });
  });
  app.get("/responders", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "dispatcher", "admin");
    return transaction(pool, async (client) => {
      const { rows } = await client.query(`
        SELECT id,unit_code,kind,status,conn_state,last_seen_at,version,capabilities,
        ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
        FROM responders ORDER BY unit_code`);
      await audit(client, {
        actor,
        action: "responders.list",
        entity: "responder",
        id: actor.id,
        correlationId: request.id,
      });
      return { responders: rows };
    });
  });
}
