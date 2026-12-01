import { registerAdmin } from "./admin.js";
import { registerMetrics } from "../../../packages/db/src/metrics.js";
import { registerCatalog } from "./catalog.js";
import { listSms } from "../../../packages/db/src/sms.js";
import { registerSnapshots } from "./snapshots.js";
import { registerIncidents } from "./incidents.js";
import { CommandFailure } from "../../../packages/db/src/dispatch.js";
import { jobs } from "../../../packages/db/src/jobs.js";
import { registerResponders } from "./responders.js";
import { z } from "zod";
import type { Config } from "../../../packages/shared/src/config.js";
import { createService } from "../../../packages/shared/src/service.js";
import { connect } from "../../../packages/db/src/connections.js";
import { transaction } from "../../../packages/db/src/transaction.js";
import { audit } from "../../../packages/db/src/audit.js";
import {
  ApiError,
  allowRole,
  authenticate,
  requireResource,
} from "./auth/guards.js";
import { registerAuth } from "./auth/routes.js";

const incidentRow = z.object({
  id: z.uuid(),
  requesterId: z.uuid(),
  typeCode: z.string(),
  status: z.string(),
  severity: z.number().int(),
  note: z.string().nullable(),
  asOfSeq: z.number().int(),
  latitude: z.number(),
  longitude: z.number(),
  responderAssigned: z.boolean(),
  responderAccepted: z.boolean(),
  tracking: z
    .object({
      id: z.uuid(),
      unitCode: z.string(),
      firstName: z.string().nullable(),
      lat: z.number().nullable(),
      lng: z.number().nullable(),
      etaSeconds: z.number().nullable(),
    })
    .nullable(),
});
const auditFilters = z.object({
  incidentId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export function buildApi(config: Config, mode: "development" | "test") {
  const db = connect(config, mode);
  const queue = jobs(
    mode === "test" ? config.TEST_REDIS_URL : config.REDIS_URL,
  );
  const app = createService("api", config, mode, db);
  queue.queue.on("error", (err) =>
    app.log.warn({ err }, "Dispatch queue error"),
  );
  app.addHook("onClose", async () => {
    await queue.queue.close();
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof CommandFailure)
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          currentState: error.currentState,
        },
      });
    if (error instanceof ApiError)
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    if (error instanceof z.ZodError)
      return reply
        .code(422)
        .send({ error: { code: "INVALID_INPUT", message: "Invalid request" } });
    request.log.error({ err: error }, "API request failed");
    return reply.code(500).send({
      error: { code: "INTERNAL_ERROR", message: "Unexpected server error" },
    });
  });
  app.register(async (scope) => {
    await registerAuth(scope, config, db);
  });
  app.get("/incidents/:id", async (request) => {
    const { actor } = await authenticate(request, config.JWT_SECRET);
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return transaction(db.pool, async (client) => {
      const result = await client.query(
        `SELECT i.id,i.requester_id AS "requesterId",i.type_code AS "typeCode",i.status,i.severity,i.note,
          i.event_seq AS "asOfSeq", ST_Y(i.location::geometry) AS latitude, ST_X(i.location::geometry) AS longitude,
          EXISTS(SELECT 1 FROM assignments a JOIN responders r ON r.id=a.responder_id
            WHERE a.incident_id=i.id AND r.user_id=$2) AS "responderAssigned",
          EXISTS(SELECT 1 FROM assignments a JOIN responders r ON r.id=a.responder_id
            WHERE a.incident_id=i.id AND r.user_id=$2 AND a.id=i.current_assignment_id
              AND a.status IN ('accepted','en_route','on_scene')) AS "responderAccepted"
          , CASE WHEN current.status IN ('accepted','en_route','on_scene') THEN
            jsonb_build_object('id',r.id,'unitCode',r.unit_code,'firstName',split_part(u.display_name,' ',1),
              'lat',ST_Y(r.location::geometry),'lng',ST_X(r.location::geometry),
              'etaSeconds',round(ST_Distance(i.location,r.location)/12))
            END AS tracking
          FROM incidents i LEFT JOIN assignments current ON current.id=i.current_assignment_id
          LEFT JOIN responders r ON r.id=current.responder_id LEFT JOIN users u ON u.id=r.user_id
          WHERE i.id=$1`,
        [id, actor.id],
      );
      const row = result.rows[0]
        ? incidentRow.parse(result.rows[0])
        : undefined;
      const staff = actor.role === "admin" || actor.role === "dispatcher";
      const own = actor.role === "requester" && row?.requesterId === actor.id;
      const responder =
        actor.role === "responder" && row?.responderAssigned === true;
      const item = requireResource(row, staff || own || responder);
      const precise = staff || own || item.responderAccepted;
      await audit(client, {
        actor,
        id,
        action: "incident.view",
        entity: "incident",
        correlationId: request.id,
        ip: request.ip,
      });
      const {
        requesterId,
        latitude,
        longitude,
        note,
        responderAssigned,
        responderAccepted,
        tracking,
        ...snapshot
      } = item;
      void [responderAssigned, responderAccepted];
      const history = await client.query(
        `SELECT seq,type,created_at,
        CASE WHEN $2 THEN payload ELSE jsonb_build_object('status',payload->>'status') END AS data
        FROM incident_events WHERE incident_id=$1 AND seq<=$3 ORDER BY seq`,
        [id, staff, snapshot.asOfSeq],
      );
      const assignments = staff
        ? await client.query(
            `SELECT a.id,r.unit_code,a.status,a.attempt_no,a.distance_m,
        a.score,a.score_breakdown,a.offered_at,a.responded_at
        FROM assignments a JOIN responders r ON r.id=a.responder_id WHERE a.incident_id=$1 ORDER BY attempt_no`,
            [id],
          )
        : null;
      return {
        ...snapshot,
        history: history.rows,
        ...(assignments ? { assignments: assignments.rows } : {}),
        ...(tracking && (staff || own || responderAccepted)
          ? { tracking }
          : {}),
        ...(staff || own ? { requesterId } : {}),
        ...(precise
          ? { location: { lat: latitude, lng: longitude }, note }
          : {}),
      };
    });
  });
  app.get("/audit", async (request) => {
    const { actor } = await authenticate(request, config.JWT_SECRET);
    allowRole(actor, "dispatcher", "admin");
    const { incidentId, actorId, from, to, limit } = auditFilters.parse(
      request.query,
    );
    return transaction(db.pool, async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM audit_log WHERE ($1::uuid IS NULL OR (entity_type='incident' AND entity_id=$1))
           AND ($2::uuid IS NULL OR actor_id=$2)
           AND ($3::timestamptz IS NULL OR created_at >= $3)
           AND ($4::timestamptz IS NULL OR created_at <= $4)
         ORDER BY created_at DESC,id DESC LIMIT $5`,
        [incidentId, actorId, from, to, limit],
      );
      await audit(client, {
        actor,
        id: incidentId ?? actor.id,
        action: "audit.view",
        entity: "audit",
        correlationId: request.id,
        ip: request.ip,
      });
      return { entries: rows };
    });
  });
  app.get("/sms/outbox", async (request) => {
    const { actor } = await authenticate(request, config.JWT_SECRET);
    allowRole(actor, "dispatcher", "admin");
    const messages = await listSms(db.pool, config.SMS_SIGNING_SECRET);
    await transaction(db.pool, (client) =>
      audit(client, {
        actor,
        action: "sms.list",
        entity: "sms",
        id: actor.id,
        correlationId: request.id,
      }),
    );
    return { messages };
  });
  registerResponders(app, db.pool, config.JWT_SECRET);
  registerIncidents(app, db.pool, config, queue);
  registerSnapshots(app, db.pool, config.JWT_SECRET);
  registerCatalog(app, db.pool, config.JWT_SECRET);
  registerMetrics(app, db.pool);
  registerAdmin(app, db.pool, config.JWT_SECRET);
  return app;
}
