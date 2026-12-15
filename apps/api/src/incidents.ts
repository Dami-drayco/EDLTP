import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { Config } from "../../../packages/shared/src/config.js";
import { coordinates } from "../../../packages/shared/src/location.js";
import { isValidArea } from "../../../packages/shared/src/nigeria.js";
import {
  answerOffer,
  createIncident,
  incidentAction,
  setAssignmentStatus,
} from "../../../packages/db/src/dispatch.js";
import type { jobs } from "../../../packages/db/src/jobs.js";
import { allowRole, ApiError, authenticate } from "./auth/guards.js";

const identifier = z.object({ id: z.uuid() });
const idempotency = z.string().trim().min(1).max(200);
const reason = z.string().trim().min(1).max(500);
const statuses = z.enum([
  "pending",
  "matching",
  "offered",
  "assigned",
  "en_route",
  "on_scene",
  "resolved",
  "cancelled",
  "unmatched",
]);

export function registerIncidents(
  app: FastifyInstance,
  pool: Pool,
  config: Config,
  queue: ReturnType<typeof jobs>,
) {
  const context = async (request: FastifyRequest) => ({
    actor: (await authenticate(request, config.JWT_SECRET)).actor,
    correlationId: request.id,
  });
  const enqueue = (request: FastifyRequest, run: () => Promise<unknown>) =>
    void run().catch((err: unknown) =>
      request.log.warn(
        { err },
        "Job enqueue failed, database recovery will retry",
      ),
    );

  app.post("/incidents", async (request, reply) => {
    const ctx = await context(request);
    allowRole(ctx.actor, "requester", "dispatcher", "admin");
    const input = coordinates
      .extend({
        typeCode: z.string().min(1).max(80),
        severity: z.number().int().min(1).max(3).optional(),
        requesterId: z.uuid().optional(),
        note: z.string().trim().max(500).optional(),
        stateId: z.string().trim().max(60).optional(),
        lga: z.string().trim().max(80).optional(),
      })
      .parse(request.body);
    if ((input.stateId || input.lga) && !isValidArea(input.stateId, input.lga)) {
      throw new ApiError(422, "INVALID_AREA", "State and LGA must match a Nigerian state and one of its LGAs");
    }
    if (
      ctx.actor.role === "requester" &&
      input.requesterId &&
      input.requesterId !== ctx.actor.id
    ) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Cannot create an incident on behalf of another requester",
      );
    }
    const requesterId =
      ctx.actor.role === "requester"
        ? ctx.actor.id
        : z.uuid().parse(input.requesterId);
    const item = await createIncident(
      pool,
      {
        ...input,
        requesterId,
        key: idempotency.parse(request.headers["idempotency-key"]),
      },
      ctx,
    );
    if (item.status === "pending")
      enqueue(request, () => queue.match(item.id, item.severity));
    return reply.code(item.created ? 201 : 200).send(item);
  });

  app.get("/incidents", async (request) => {
    const ctx = await context(request);
    allowRole(ctx.actor, "dispatcher", "admin");
    const filter = z
      .object({
        status: statuses.optional(),
        typeCode: z.string().max(80).optional(),
        severity: z.coerce.number().int().min(1).max(3).optional(),
        stateId: z.string().max(60).optional(),
        lga: z.string().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().nonnegative().default(0),
      })
      .parse(request.query);
    const { rows } = await pool.query(
      `SELECT id,type_code,severity,status,event_seq AS "asOfSeq",created_at,state_id,lga,
        ST_Y(location::geometry) AS lat,ST_X(location::geometry) AS lng
        FROM incidents WHERE ($1::incident_status IS NULL OR status=$1)
        AND ($2::text IS NULL OR type_code=$2) AND ($3::int IS NULL OR severity=$3)
        AND ($4::text IS NULL OR state_id=$4) AND ($5::text IS NULL OR lga=$5)
        ORDER BY created_at DESC,id DESC LIMIT $6 OFFSET $7`,
      [
        filter.status,
        filter.typeCode,
        filter.severity,
        filter.stateId,
        filter.lga,
        filter.limit,
        filter.offset,
      ],
    );
    return { incidents: rows };
  });

  for (const [endpoint, decision] of [
    ["accept", "accepted"],
    ["decline", "declined"],
  ] as const) {
    app.post(`/offers/:id/${endpoint}`, async (request) => {
      const ctx = await context(request);
      allowRole(ctx.actor, "responder");
      const payload = z
        .object({ reason: reason.optional() })
        .parse(request.body ?? {});
      const response = await answerOffer(
        pool,
        identifier.parse(request.params).id,
        decision,
        { ...ctx, ...payload },
        idempotency.parse(request.headers["idempotency-key"]),
      );
      return response;
    });
  }
  app.post("/assignments/:id/status", async (request) => {
    const ctx = await context(request);
    allowRole(ctx.actor, "responder", "dispatcher", "admin");
    const payload = z
      .object({
        status: z.enum(["en_route", "on_scene", "completed"]),
        reason: reason.optional(),
      })
      .parse(request.body);
    if (ctx.actor.role === "dispatcher") reason.parse(payload.reason);
    return setAssignmentStatus(
      pool,
      identifier.parse(request.params).id,
      payload.status,
      { ...ctx, reason: payload.reason },
    );
  });
  app.post("/incidents/:id/cancel", async (request) => {
    const ctx = await context(request);
    allowRole(ctx.actor, "requester", "dispatcher", "admin");
    const payload = z
      .object({ reason: reason.optional() })
      .parse(request.body ?? {});
    if (ctx.actor.role !== "requester") reason.parse(payload.reason);
    return incidentAction(pool, identifier.parse(request.params).id, "cancel", {
      ...ctx,
      ...payload,
    });
  });
  app.post("/incidents/:id/reassign", async (request) => {
    const ctx = await context(request);
    allowRole(ctx.actor, "dispatcher", "admin");
    const payload = z.object({ reason }).parse(request.body);
    return incidentAction(
      pool,
      identifier.parse(request.params).id,
      "reassign",
      { ...ctx, ...payload },
    );
  });
  app.post("/incidents/:id/force-assign", async (request) => {
    const ctx = await context(request);
    allowRole(ctx.actor, "dispatcher", "admin");
    const payload = z
      .object({
        reason,
        responderId: z.uuid(),
        version: z.number().int().nonnegative(),
      })
      .parse(request.body);
    return incidentAction(
      pool,
      identifier.parse(request.params).id,
      "force",
      { ...ctx, reason: payload.reason },
      {
        id: payload.responderId,
        version: payload.version,
        seconds: config.OFFER_TIMEOUT_SECONDS,
      },
    );
  });
}
