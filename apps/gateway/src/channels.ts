import type { Pool } from "pg";
import type { Actor } from "../../../packages/shared/src/auth.js";
import type { WireEvent } from "../../../packages/shared/src/protocol.js";

export async function canSubscribe(
  pool: Pool,
  actor: Actor,
  ch: string,
  unitId?: string,
) {
  if (ch === "dispatch:all")
    return actor.role === "dispatcher" || actor.role === "admin";
  if (ch.startsWith("responder:"))
    return actor.role === "responder" && ch === `responder:${unitId}`;
  if (actor.role === "dispatcher" || actor.role === "admin") return true;
  const incidentId = ch.slice(9);
  if (actor.role === "requester") {
    return (
      (
        await pool.query(
          "SELECT 1 FROM incidents WHERE id=$1 AND requester_id=$2",
          [incidentId, actor.id],
        )
      ).rowCount === 1
    );
  }
  return (
    (
      await pool.query(
        `SELECT 1 FROM incidents i JOIN assignments a ON a.id=i.current_assignment_id
    WHERE i.id=$1 AND a.responder_id=$2 AND a.status IN ('accepted','en_route','on_scene')`,
        [incidentId, unitId],
      )
    ).rowCount === 1
  );
}

export function audience(event: WireEvent, actor: Actor): WireEvent {
  if (
    !("seq" in event) ||
    actor.role === "dispatcher" ||
    actor.role === "admin"
  )
    return event;
  const data = { ...event.data };
  delete data.top;
  delete data.reason;
  delete data.correlationId;
  if (
    actor.role === "requester" &&
    [
      "assignment.offered",
      "assignment.declined",
      "assignment.timed_out",
    ].includes(event.type)
  ) {
    delete data.responderId;
    delete data.assignmentId;
    delete data.expiresAt;
  }
  return { ...event, data };
}
