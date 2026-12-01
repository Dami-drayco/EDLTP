import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Config } from "../../shared/src/config.js";
import { createSmsToken, encryptSms } from "../../shared/src/sms.js";
import { audit } from "./audit.js";
import { event, incidentState, lockIncident } from "./dispatch.js";
import { transaction } from "./transaction.js";

type Suspect = { id: string; incident_id: string | null };
type State = {
  id: string;
  status: string;
  conn_state: string;
  age: number;
  assignment_id: string | null;
  assignment_status: string | null;
  expires_at: Date | null;
};

async function message(
  client: PoolClient,
  config: Config,
  unit: State,
  incidentId: string,
  kind: "offer" | "check_in",
  correlationId: string,
) {
  if (!unit.assignment_id) return;
  const token = createSmsToken(config.SMS_SIGNING_SECRET);
  const link = `http://127.0.0.1:${config.SMS_SIM_PORT}/sms/r/${token.token}`;
  const body =
    kind === "offer"
      ? `Simulated dispatch offer. Respond at ${link}`
      : "Simulated dispatch check-in. Reconnect to the responder terminal.";
  const created = await client.query(
    `INSERT INTO sms_outbox(responder_id,incident_id,assignment_id,body,token_hash,kind,expires_at)
      SELECT $1,$2,$3,$4,$5,$6,$7::timestamptz
      WHERE $7::timestamptz IS NULL OR $7::timestamptz>clock_timestamp()
      ON CONFLICT (assignment_id,kind) DO NOTHING RETURNING id`,
    [
      unit.id,
      incidentId,
      unit.assignment_id,
      encryptSms(body, config.SMS_SIGNING_SECRET),
      token.hash,
      kind,
      kind === "offer" ? unit.expires_at : null,
    ],
  );
  if (created.rowCount)
    await event(
      client,
      incidentId,
      "sms.queued",
      { responderId: unit.id, kind },
      { correlationId },
    );
}

export async function inspectPresence(pool: Pool, config: Config) {
  const { rows } = await pool.query<Suspect>(
    `
    SELECT r.id,a.incident_id FROM responders r
    LEFT JOIN assignments a ON a.responder_id=r.id AND a.status IN ('offered','accepted','en_route','on_scene')
    WHERE r.last_seen_at<=clock_timestamp()-$1*interval '1 second'
      AND (r.conn_state<>'disconnected' OR r.status<>'offline')
    ORDER BY (a.incident_id IS NOT NULL) DESC,r.last_seen_at LIMIT 250`,
    [config.HEARTBEAT_DEGRADED_SECONDS],
  );
  await Promise.all(
    rows.map((suspect) =>
      transaction(pool, async (client) => {
        const exists = suspect.incident_id
          ? await client.query(
              "SELECT id FROM incidents WHERE id=$1 FOR UPDATE SKIP LOCKED",
              [suspect.incident_id],
            )
          : undefined;
        if (exists && !exists.rowCount) return;
        const incident = suspect.incident_id
          ? await lockIncident(client, suspect.incident_id)
          : undefined;
        const {
          rows: [unit],
        } = await client.query<State>(
          `
      SELECT r.id,r.status,r.conn_state,EXTRACT(epoch FROM clock_timestamp()-r.last_seen_at)::float8 AS age,
        a.id AS assignment_id,a.status AS assignment_status,a.expires_at
      FROM responders r LEFT JOIN assignments a ON a.responder_id=r.id AND a.status IN ('offered','accepted','en_route','on_scene')
      WHERE r.id=$1 FOR UPDATE OF r SKIP LOCKED`,
          [suspect.id],
        );
        if (!unit || unit.age < config.HEARTBEAT_DEGRADED_SECONDS) return;
        if (
          unit.assignment_id &&
          (!incident || incident.current_assignment_id !== unit.assignment_id)
        )
          return;
        const correlationId = randomUUID();
        if (unit.conn_state === "connected") {
          const changed = await client.query(
            "UPDATE responders SET conn_state='degraded',version=version+1 WHERE id=$1 AND conn_state='connected'",
            [unit.id],
          );
          if (changed.rowCount)
            await audit(client, {
              action: "responder.degraded",
              entity: "responder",
              id: unit.id,
              correlationId,
            });
        }
        if (unit.assignment_status === "offered" && incident) {
          await message(
            client,
            config,
            unit,
            incident.id,
            "offer",
            correlationId,
          );
          return;
        }
        if (
          unit.assignment_id &&
          incident &&
          unit.age >= config.HEARTBEAT_CHECK_IN_SECONDS
        ) {
          await message(
            client,
            config,
            unit,
            incident.id,
            "check_in",
            correlationId,
          );
        }
        if (unit.age < config.HEARTBEAT_OFFLINE_SECONDS) return;
        if (unit.assignment_id && incident) {
          const ended = await client.query(
            `UPDATE assignments SET status='failed_offline',responded_at=clock_timestamp()
        WHERE id=$1 AND status IN ('accepted','en_route','on_scene') RETURNING id`,
            [unit.assignment_id],
          );
          if (!ended.rowCount) return;
          await incidentState(client, incident, "matching", null);
          await event(
            client,
            incident.id,
            "assignment.failed_offline",
            {
              responderId: unit.id,
              assignmentId: unit.assignment_id,
              status: "matching",
              standDown: true,
            },
            { correlationId },
          );
        }
        const offline = await client.query(
          `UPDATE responders SET conn_state='disconnected',status='offline',version=version+1
      WHERE id=$1 AND (conn_state<>'disconnected' OR status<>'offline')`,
          [unit.id],
        );
        if (offline.rowCount)
          await audit(client, {
            action: "responder.offline",
            entity: "responder",
            id: unit.id,
            correlationId,
          });
      }),
    ),
  );
}
