import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { audit } from "./audit.js";
import { findCandidates, searchRings } from "./candidates.js";
import { transaction } from "./transaction.js";
import { scoreCandidate } from "../../shared/src/scoring.js";
import { canTransition, machines } from "../../shared/src/transitions.js";
import type { Actor } from "../../shared/src/auth.js";

type IncidentStatus = keyof typeof machines.incident;
type AssignmentStatus = keyof typeof machines.assignment;
type Context = { actor?: Actor; correlationId: string; reason?: string };
type Incident = {
  id: string;
  requester_id: string;
  type_code: string;
  severity: number;
  status: IncidentStatus;
  current_assignment_id: string | null;
  unmatched_since: Date | null;
  escalated_at: Date | null;
};
type Assignment = {
  id: string;
  incident_id: string;
  responder_id: string;
  status: AssignmentStatus;
  expires_at: Date;
};
const live = ["offered", "accepted", "en_route", "on_scene"];
export class CommandFailure extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly currentState?: unknown,
  ) {
    super(message);
  }
}
const missing = () =>
  new CommandFailure(404, "NOT_FOUND", "Resource not found");
const conflict = (state: unknown) =>
  new CommandFailure(
    409,
    "STATE_CONFLICT",
    "Action conflicts with current state",
    state,
  );

export async function lockIncident(client: PoolClient, id: string) {
  const { rows } = await client.query<Incident>(
    "SELECT * FROM incidents WHERE id=$1 FOR UPDATE",
    [id],
  );
  if (!rows[0]) throw missing();
  return rows[0];
}

export async function event(
  client: PoolClient,
  id: string,
  type: string,
  data: object,
  ctx: Context,
) {
  const { rows } = await client.query<{ event_seq: number }>(
    "UPDATE incidents SET event_seq=event_seq+1 WHERE id=$1 RETURNING event_seq",
    [id],
  );
  const sequence = rows[0]?.event_seq;
  if (sequence === undefined) throw missing();
  await client.query(
    "INSERT INTO incident_events(incident_id,seq,type,payload,actor_id) VALUES($1,$2,$3,$4,$5)",
    [
      id,
      sequence,
      type,
      JSON.stringify({
        ...data,
        reason: ctx.reason,
        correlationId: ctx.correlationId,
      }),
      ctx.actor?.id,
    ],
  );
  await audit(client, {
    actor: ctx.actor,
    action: type,
    entity: "incident",
    id,
    after: { ...data, reason: ctx.reason },
    correlationId: ctx.correlationId,
  });
}

export async function incidentState(
  client: PoolClient,
  row: Incident,
  next: IncidentStatus,
  assignment: string | null,
) {
  const result = await client.query(
    `UPDATE incidents SET status=$2::incident_status,current_assignment_id=$3,updated_at=clock_timestamp(),
      resolved_at=CASE WHEN $2::incident_status='resolved' THEN clock_timestamp() ELSE resolved_at END,
      next_match_at=CASE WHEN $2::incident_status='unmatched' THEN clock_timestamp()+interval '10 seconds' ELSE NULL END,
      unmatched_since=CASE WHEN $2::incident_status='unmatched' THEN COALESCE(unmatched_since,clock_timestamp()) ELSE unmatched_since END
      WHERE id=$1 AND status=$4`,
    [row.id, next, assignment, row.status],
  );
  if (!result.rowCount) throw conflict(row.status);
  row.status = next;
  row.current_assignment_id = assignment;
}

export async function createIncident(
  pool: Pool,
  input: {
    requesterId: string;
    typeCode: string;
    severity?: number;
    lat: number;
    lng: number;
    note?: string;
    stateId?: string;
    lga?: string;
    key: string;
  },
  ctx: Context,
) {
  return transaction(pool, async (client) => {
    const inserted = await client.query<Incident>(
      `INSERT INTO incidents(requester_id,type_code,severity,note,location,idempotency_key,state_id,lga)
       SELECT u.id,t.code,COALESCE($3,t.default_severity),$4,ST_MakePoint($5,$6)::geography,$7,$8,$9
       FROM incident_types t CROSS JOIN users u WHERE t.code=$2 AND u.id=$1 AND u.role='requester'
       ON CONFLICT (requester_id,idempotency_key) DO NOTHING RETURNING *`,
      [
        input.requesterId,
        input.typeCode,
        input.severity,
        input.note,
        input.lng,
        input.lat,
        input.key,
        input.stateId ?? null,
        input.lga ?? null,
      ],
    );
    const row = inserted.rows[0];
    if (row) {
      await event(
        client,
        row.id,
        "incident.created",
        { status: row.status, severity: row.severity, typeCode: row.type_code },
        ctx,
      );
      return {
        id: row.id,
        status: row.status,
        severity: row.severity,
        created: true,
      };
    }
    const { rows } = await client.query<Incident>(
      "SELECT * FROM incidents WHERE requester_id=$1 AND idempotency_key=$2",
      [input.requesterId, input.key],
    );
    const existing = rows[0];
    if (!existing)
      throw new CommandFailure(
        422,
        "INVALID_INCIDENT",
        "Unknown incident type or requester",
      );
    return {
      id: existing.id,
      status: existing.status,
      severity: existing.severity,
      created: false,
    };
  });
}

async function reserve(client: PoolClient, id: string, version?: number) {
  return (
    (
      await client.query(
        `UPDATE responders SET status='reserved',version=version+1
     WHERE id=$1 AND status='available' AND conn_state='connected'
       AND last_seen_at > clock_timestamp()-interval '15 seconds'
       AND ($2::int IS NULL OR version=$2) RETURNING id`,
        [id, version],
      )
    ).rowCount === 1
  );
}
async function offer(
  client: PoolClient,
  row: Incident,
  id: string,
  seconds: number,
  ctx: Context,
  score?: { score: number; distanceM: number; breakdown: object },
  top: readonly object[] = [],
) {
  const { rows } = await client.query<Assignment>(
    `INSERT INTO assignments (incident_id,responder_id,status,attempt_no,score,distance_m,score_breakdown,offered_at,expires_at)
      SELECT $1,$2,'offered',COALESCE(max(attempt_no),0)+1,$3,$4,$5,clock_timestamp(),
        clock_timestamp()+$6*interval '1 second' FROM assignments WHERE incident_id=$1 RETURNING *`,
    [row.id, id, score?.score, score?.distanceM, score?.breakdown, seconds],
  );
  if (!rows[0]) throw new Error("Offer insert returned no row");
  const assignment = rows[0];
  await incidentState(client, row, "offered", assignment.id);
  await event(
    client,
    row.id,
    "assignment.offered",
    {
      status: "offered",
      assignmentId: assignment.id,
      responderId: id,
      expiresAt: assignment.expires_at,
      top,
    },
    ctx,
  );
  return assignment;
}

export async function matchIncident(pool: Pool, id: string, seconds: number) {
  return transaction(pool, async (client) => {
    const row = await lockIncident(client, id);
    if (
      !["pending", "matching", "unmatched"].includes(row.status) ||
      row.escalated_at
    )
      return null;
    const ctx = { correlationId: randomUUID() };
    if (row.status === "unmatched") {
      const due = await client.query(
        "SELECT 1 FROM incidents WHERE id=$1 AND next_match_at <= clock_timestamp()",
        [id],
      );
      if (!due.rowCount) return null;
    }
    if (row.status !== "matching") {
      await incidentState(client, row, "matching", null);
      await event(client, id, "incident.matching", { status: "matching" }, ctx);
    }
    const {
      rows: [spec],
    } = await client.query<{
      kind: "ambulance" | "police" | "fire";
      required: string[];
      preferred: string[];
      lat: number;
      lng: number;
    }>(
      `SELECT t.responder_kind AS kind,t.required_capabilities AS required,t.preferred_capabilities AS preferred,
       ST_Y(i.location::geometry) AS lat,ST_X(i.location::geometry) AS lng
       FROM incidents i JOIN incident_types t ON t.code=i.type_code WHERE i.id=$1`,
      [id],
    );
    if (!spec) throw new Error("Incident type configuration missing");
    const excluded = await client.query<{ responder_id: string }>(
      "SELECT responder_id FROM assignments WHERE incident_id=$1 AND status IN ('declined','timed_out','failed_offline')",
      [id],
    );
    const { radius, candidates } = await searchRings((r) =>
      findCandidates(
        client,
        spec,
        r,
        spec.required,
        excluded.rows.map((item) => item.responder_id),
        50,
      ),
    );
    const ranked = candidates
      .map((candidate) => ({
        ...candidate,
        ...scoreCandidate(candidate, spec.preferred, radius, row.severity),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.distanceM - b.distanceM ||
          b.idleMinutes - a.idleMinutes ||
          a.id.localeCompare(b.id),
      );
    for (const candidate of ranked) {
      if (await reserve(client, candidate.id)) {
        await client.query(
          "UPDATE incidents SET unmatched_since=NULL WHERE id=$1",
          [id],
        );
        return offer(
          client,
          row,
          candidate.id,
          seconds,
          ctx,
          candidate,
          ranked.slice(0, 5),
        );
      }
    }
    await incidentState(client, row, "unmatched", null);
    await event(client, id, "incident.unmatched", { status: "unmatched" }, ctx);
    const escalated = await client.query(
      `UPDATE incidents SET escalated_at=clock_timestamp(),next_match_at=NULL
      WHERE id=$1 AND status='unmatched' AND escalated_at IS NULL AND unmatched_since<=clock_timestamp()-interval '2 minutes'`,
      [id],
    );
    if (escalated.rowCount)
      await event(
        client,
        id,
        "incident.escalated",
        { status: "unmatched" },
        ctx,
      );
    return null;
  });
}

async function getAssignment(client: PoolClient, id: string) {
  const {
    rows: [assignment],
  } = await client.query<Assignment>("SELECT * FROM assignments WHERE id=$1", [
    id,
  ]);
  if (!assignment) throw missing();
  return assignment;
}

async function unitBelongs(client: PoolClient, id: string, user: string) {
  return (
    (
      await client.query(
        "SELECT 1 FROM responders WHERE id=$1 AND user_id=$2",
        [id, user],
      )
    ).rowCount === 1
  );
}

async function release(
  client: PoolClient,
  id: string,
  from: "reserved" | "busy",
  completed = false,
) {
  const result = await client.query(
    `UPDATE responders SET
    status=CASE WHEN conn_state='disconnected' THEN 'offline'::responder_status ELSE 'available'::responder_status END,
    version=version+1,last_completed_at=CASE WHEN $3 THEN clock_timestamp() ELSE last_completed_at END
    WHERE id=$1 AND status=$2`,
    [id, from, completed],
  );
  if (!result.rowCount) throw conflict(from);
}

export async function changeOfferInTransaction(
  client: PoolClient,
  id: string,
  mode: "accepted" | "declined" | "timed_out",
  ctx: Context,
  key?: string,
) {
  const initial = await getAssignment(client, id);
  const row = await lockIncident(client, initial.incident_id);
  const assignment = await getAssignment(client, id);
  if (
    ctx.actor &&
    !(await unitBelongs(client, assignment.responder_id, ctx.actor.id))
  )
    throw missing();
  if (ctx.actor && key) {
    const inserted = await client.query(
      "INSERT INTO offer_idempotency VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [ctx.actor.id, key, id, mode],
    );
    if (!inserted.rowCount) {
      const {
        rows: [saved],
      } = await client.query<{ assignment_id: string; action: string }>(
        "SELECT assignment_id,action FROM offer_idempotency WHERE actor_id=$1 AND key=$2",
        [ctx.actor.id, key],
      );
      if (!saved || saved.assignment_id !== id || saved.action !== mode)
        throw conflict(assignment.status);
      return {
        assignmentId: id,
        incidentId: row.id,
        status: mode,
        replayed: true,
      };
    }
  }
  const updated = await client.query<Assignment>(
    `UPDATE assignments SET status=$2::assignment_status,responded_at=clock_timestamp(),decline_reason=$3
       WHERE id=$1 AND status='offered' AND
       CASE WHEN $2::assignment_status='timed_out' THEN expires_at<=clock_timestamp() ELSE expires_at>clock_timestamp() END
       RETURNING *`,
    [id, mode, ctx.reason],
  );
  if (!updated.rowCount) throw conflict(assignment.status);
  if (row.status !== "offered" || row.current_assignment_id !== id)
    throw conflict(row.status);
  if (mode === "accepted") {
    const unit = await client.query(
      "UPDATE responders SET status='busy',version=version+1 WHERE id=$1 AND status='reserved' RETURNING id",
      [assignment.responder_id],
    );
    if (!unit.rowCount) throw conflict(assignment.status);
    await incidentState(client, row, "assigned", id);
  } else {
    await release(client, assignment.responder_id, "reserved");
    await incidentState(client, row, "matching", null);
  }
  await event(
    client,
    row.id,
    `assignment.${mode}`,
    {
      assignmentId: id,
      responderId: assignment.responder_id,
      status: row.status,
    },
    ctx,
  );
  return {
    assignmentId: id,
    incidentId: row.id,
    status: mode,
    replayed: false,
  };
}

function changeOffer(
  pool: Pool,
  id: string,
  mode: "accepted" | "declined" | "timed_out",
  ctx: Context,
  key?: string,
) {
  return transaction(pool, (client) =>
    changeOfferInTransaction(client, id, mode, ctx, key),
  );
}
export const answerOffer = (
  pool: Pool,
  id: string,
  decision: "accepted" | "declined",
  ctx: Context,
  key: string,
) => changeOffer(pool, id, decision, ctx, key);
export async function timeoutOffer(pool: Pool, id: string) {
  try {
    return await changeOffer(pool, id, "timed_out", {
      correlationId: randomUUID(),
    });
  } catch (error) {
    if (
      error instanceof CommandFailure &&
      [404, 409].includes(error.statusCode)
    )
      return null;
    throw error;
  }
}

export async function setAssignmentStatus(
  pool: Pool,
  id: string,
  next: "en_route" | "on_scene" | "completed",
  ctx: Context,
) {
  return transaction(pool, async (client) => {
    const first = await getAssignment(client, id);
    const row = await lockIncident(client, first.incident_id);
    const a = await getAssignment(client, id);
    if (
      ctx.actor?.role === "responder" &&
      !(await unitBelongs(client, a.responder_id, ctx.actor.id))
    )
      throw missing();
    if (
      !canTransition(
        "assignment",
        a.status,
        next,
        ctx.actor?.role ?? "system",
      ) ||
      row.current_assignment_id !== id
    )
      throw conflict(a.status);
    const updated = await client.query(
      "UPDATE assignments SET status=$2 WHERE id=$1 AND status=$3",
      [id, next, a.status],
    );
    if (!updated.rowCount) throw conflict(a.status);
    if (next === "completed")
      await release(client, a.responder_id, "busy", true);
    await incidentState(
      client,
      row,
      next === "completed" ? "resolved" : next,
      id,
    );
    await event(
      client,
      row.id,
      `assignment.${next}`,
      { assignmentId: id, responderId: a.responder_id, status: row.status },
      ctx,
    );
    return { id, status: next };
  });
}

export async function incidentAction(
  pool: Pool,
  id: string,
  action: "cancel" | "reassign" | "force",
  ctx: Context,
  target?: { id: string; version: number; seconds: number },
) {
  return transaction(pool, async (client) => {
    const row = await lockIncident(client, id);
    if (ctx.actor?.role === "requester" && row.requester_id !== ctx.actor.id)
      throw missing();
    if (
      row.status === "resolved" ||
      row.status === "cancelled" ||
      (action === "cancel" &&
        !canTransition(
          "incident",
          row.status,
          "cancelled",
          ctx.actor?.role ?? "system",
        ))
    )
      throw conflict(row.status);
    const prior = row.current_assignment_id
      ? await getAssignment(client, row.current_assignment_id)
      : undefined;
    if (prior && live.includes(prior.status)) {
      const ended = await client.query(
        "UPDATE assignments SET status='cancelled',responded_at=clock_timestamp() WHERE id=$1 AND status=$2",
        [prior.id, prior.status],
      );
      if (!ended.rowCount) throw conflict(prior.status);
      await release(
        client,
        prior.responder_id,
        prior.status === "offered" ? "reserved" : "busy",
      );
      await event(
        client,
        id,
        "assignment.cancelled",
        { assignmentId: prior.id, responderId: prior.responder_id },
        ctx,
      );
    }
    if (action === "cancel") {
      await incidentState(client, row, "cancelled", null);
      await event(
        client,
        id,
        "incident.cancelled",
        { status: "cancelled" },
        ctx,
      );
    } else {
      await incidentState(client, row, "matching", null);
      await client.query(
        "UPDATE incidents SET unmatched_since=NULL,escalated_at=NULL WHERE id=$1",
        [id],
      );
      await event(
        client,
        id,
        `incident.${action}`,
        { status: "matching", responderId: target?.id },
        ctx,
      );
      if (target) {
        if (!(await reserve(client, target.id, target.version)))
          throw conflict("responder_unavailable_or_version_changed");
        const a = await offer(client, row, target.id, target.seconds, ctx);
        return {
          id,
          status: row.status,
          assignmentId: a.id,
          expiresAt: a.expires_at,
        };
      }
    }
    return { id, status: row.status };
  });
}
