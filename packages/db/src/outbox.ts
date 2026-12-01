import type { Pool, PoolClient } from "pg";
import type { Redis } from "ioredis";
import type { SequencedEvent } from "../../shared/src/protocol.js";
import { relayTopic } from "../../shared/src/protocol.js";

type Stored = {
  id: string;
  incident_id: string;
  seq: number;
  type: string;
  created_at: Date;
  payload: Record<string, unknown>;
};
const responderTypes = new Set([
  "assignment.offered",
  "assignment.cancelled",
  "assignment.declined",
  "assignment.timed_out",
  "assignment.failed_offline",
]);
function eventFor(row: Stored, ch: string, seq: number): SequencedEvent {
  return {
    v: 1,
    ch,
    seq,
    type: row.type,
    ts: row.created_at.toISOString(),
    data: { ...row.payload, incidentId: row.incident_id },
  };
}

async function materialize(client: PoolClient, row: Stored, channel: string) {
  // The relay holds a session lock. Reusing an existing row after a publish
  // failure gives duplicate delivery the original channel sequence.
  const existing = await client.query<{ seq: number }>(
    "SELECT seq FROM channel_events WHERE channel=$1 AND event_id=$2",
    [channel, row.id],
  );
  if (existing.rows[0]) return eventFor(row, channel, existing.rows[0].seq);
  const result = await client.query<{ seq: number }>(
    `
    WITH next AS (
      INSERT INTO channel_cursors VALUES($1,1) ON CONFLICT(channel) DO UPDATE
      SET last_seq=channel_cursors.last_seq+1 RETURNING last_seq
    ) INSERT INTO channel_events(channel,seq,event_id) SELECT $1,last_seq,$2 FROM next RETURNING seq`,
    [channel, row.id],
  );
  const seq = result.rows[0]?.seq;
  if (!seq) throw new Error("Could not allocate channel sequence");
  return eventFor(row, channel, seq);
}

export async function relayOutbox(pool: Pool, redis: Redis) {
  const client = await pool.connect();
  try {
    const lock = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(842602) AS acquired",
    );
    if (!lock.rows[0]?.acquired) return 0;
    try {
      const { rows } = await client.query<Stored>(`
        SELECT id,incident_id,seq,type,created_at,payload FROM incident_events
        WHERE published_at IS NULL ORDER BY id LIMIT 100`);
      for (const row of rows) {
        const dispatcher = await materialize(client, row, "dispatch:all");
        const messages = [
          eventFor(row, `incident:${row.incident_id}`, row.seq),
          dispatcher,
        ];
        const responder = row.payload.responderId;
        if (typeof responder === "string" && responderTypes.has(row.type)) {
          messages.push(
            await materialize(client, row, `responder:${responder}`),
          );
        }
        // Publish outside a PostgreSQL transaction. A crash between publish
        // and mark only yields duplicates, which are safe with stable sequences.
        for (const message of messages)
          await redis.publish(
            relayTopic(redis.options.db),
            JSON.stringify(message),
          );
        await client.query(
          "UPDATE incident_events SET published_at=clock_timestamp() WHERE id=$1 AND published_at IS NULL",
          [row.id],
        );
      }
      return rows.length;
    } finally {
      await client.query("SELECT pg_advisory_unlock(842602)");
    }
  } finally {
    client.release();
  }
}

export async function readReplay(
  pool: Pool,
  ch: string,
  after: number,
  limit: number,
) {
  const incident = ch.startsWith("incident:");
  const id = incident ? ch.slice(9) : ch;
  const { rows } = incident
    ? await pool.query<Stored>(
        `SELECT id,incident_id,seq,type,created_at,payload FROM incident_events
        WHERE incident_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`,
        [id, after, limit],
      )
    : await pool.query<Stored>(
        `SELECT e.id,e.incident_id,c.seq,e.type,e.created_at,e.payload
        FROM channel_events c JOIN incident_events e ON e.id=c.event_id
        WHERE c.channel=$1 AND c.seq>$2 ORDER BY c.seq LIMIT $3`,
        [id, after, limit],
      );
  return rows.map((row) => eventFor(row, ch, row.seq));
}

export async function channelCursor(pool: Pool, ch: string) {
  const result = ch.startsWith("incident:")
    ? await pool.query<{ seq: number }>(
        "SELECT event_seq AS seq FROM incidents WHERE id=$1",
        [ch.slice(9)],
      )
    : await pool.query<{ seq: number }>(
        "SELECT last_seq AS seq FROM channel_cursors WHERE channel=$1",
        [ch],
      );
  return result.rows[0]?.seq ?? 0;
}
