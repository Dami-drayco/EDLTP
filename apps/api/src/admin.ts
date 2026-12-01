import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../../../packages/db/src/audit.js";
import { transaction } from "../../../packages/db/src/transaction.js";
import { responderKind } from "../../../packages/shared/src/location.js";
import {
  allowRole,
  ApiError,
  authenticate,
  requireResource,
} from "./auth/guards.js";

const identifier = z.object({ id: z.uuid() });
export function registerAdmin(
  app: FastifyInstance,
  pool: Pool,
  secret: string,
) {
  app.get("/admin/users", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "admin");
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(100).default(50) })
      .parse(request.query);
    return transaction(pool, async (client) => {
      const { rows } = await client.query(
        "SELECT id,email,role,display_name FROM users ORDER BY email LIMIT $1",
        [limit],
      );
      await audit(client, {
        actor,
        action: "admin.users.list",
        entity: "user",
        id: actor.id,
        correlationId: request.id,
      });
      return { users: rows };
    });
  });
  app.patch("/admin/users/:id", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "admin");
    const { id } = identifier.parse(request.params);
    const { displayName } = z
      .object({ displayName: z.string().trim().min(1).max(80) })
      .parse(request.body);
    return transaction(pool, async (client) => {
      const before = requireResource(
        (
          await client.query(
            "SELECT id,role,display_name FROM users WHERE id=$1 FOR UPDATE",
            [id],
          )
        ).rows[0],
        true,
      );
      const updated = await client.query(
        "UPDATE users SET display_name=$2 WHERE id=$1 RETURNING id,role,display_name",
        [id, displayName],
      );
      const after = updated.rows[0];
      await audit(client, {
        actor,
        action: "admin.user.updated",
        entity: "user",
        id,
        before,
        after,
        correlationId: request.id,
      });
      return after;
    });
  });
  app.patch("/admin/responders/:id", async (request) => {
    const { actor } = await authenticate(request, secret);
    allowRole(actor, "admin");
    const { id } = identifier.parse(request.params);
    const { kind, capabilities, version } = z
      .object({
        kind: responderKind,
        capabilities: z
          .array(
            z
              .string()
              .trim()
              .regex(/^[a-z0-9_]{1,30}$/),
          )
          .max(20),
        version: z.number().int().nonnegative(),
      })
      .parse(request.body);
    return transaction(pool, async (client) => {
      const before = requireResource(
        (
          await client.query(
            "SELECT id,kind,capabilities,version FROM responders WHERE id=$1 FOR UPDATE",
            [id],
          )
        ).rows[0],
        true,
      );
      const changed = await client.query(
        `UPDATE responders SET kind=$2,capabilities=$3,version=version+1
        WHERE id=$1 AND version=$4 AND status IN ('available','offline') RETURNING id,kind,capabilities,version`,
        [id, kind, [...new Set(capabilities)], version],
      );
      const after = changed.rows[0];
      if (!after)
        throw new ApiError(
          409,
          "UNIT_VERSION_CONFLICT",
          "Unit is assigned or its version changed",
        );
      await audit(client, {
        actor,
        action: "admin.responder.updated",
        entity: "responder",
        id,
        before,
        after,
        correlationId: request.id,
      });
      return after;
    });
  });
}
