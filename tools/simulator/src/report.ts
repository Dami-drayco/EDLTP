import type { Pool } from "pg";

export function percentile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? null;
}
export async function inspectRun(
  pool: Pool,
  incidentIds: string[],
  offline: Map<string, number>,
) {
  const { rows } = await pool.query<{
    id: string;
    status: string;
    latency_ms: number | null;
    missing_events: boolean;
    offline_offer: Date | null;
  }>(
    `
    SELECT i.id,i.status,EXTRACT(epoch FROM (
      COALESCE((SELECT min(a.offered_at) FROM assignments a WHERE a.incident_id=i.id),
       (SELECT min(e.created_at) FROM incident_events e WHERE e.incident_id=i.id AND e.type='incident.unmatched'))-i.created_at
    ))::float8*1000 AS latency_ms,
    (SELECT count(*)<>i.event_seq OR COALESCE(min(e.seq),0)<>CASE WHEN i.event_seq>0 THEN 1 ELSE 0 END
      OR COALESCE(max(e.seq),0)<>i.event_seq FROM incident_events e WHERE e.incident_id=i.id) AS missing_events,
    (SELECT min(new.offered_at) FROM assignments old JOIN assignments new
      ON new.incident_id=old.incident_id AND new.attempt_no>old.attempt_no
      WHERE old.incident_id=i.id AND old.status='failed_offline') AS offline_offer
    FROM incidents i WHERE i.id=ANY($1::uuid[])`,
    [incidentIds],
  );
  const wrong = await pool.query<{ detail: string }>(
    `
    WITH live AS (SELECT * FROM assignments WHERE status IN ('offered','accepted','en_route','on_scene')),
    involved AS (SELECT DISTINCT responder_id FROM assignments WHERE incident_id=ANY($1::uuid[]))
    SELECT 'responder has multiple live assignments: '||responder_id AS detail
      FROM live WHERE responder_id IN (SELECT responder_id FROM involved) GROUP BY responder_id HAVING count(*)>1
    UNION ALL SELECT 'incident has multiple live assignments: '||incident_id
      FROM live WHERE incident_id=ANY($1::uuid[]) GROUP BY incident_id HAVING count(*)>1
    UNION ALL SELECT 'assignment lacks required capabilities: '||a.id
      FROM assignments a JOIN responders r ON r.id=a.responder_id JOIN incidents i ON i.id=a.incident_id
      JOIN incident_types t ON t.code=i.type_code
      WHERE i.id=ANY($1::uuid[]) AND (r.kind<>t.responder_kind OR NOT (r.capabilities@>t.required_capabilities))`,
    [incidentIds],
  );
  const counts = await pool.query<{
    declines: number;
    timeouts: number;
    reassignments: number;
    offlineRecoveries: number;
  }>(
    `
    SELECT count(*) FILTER(WHERE status='declined')::int AS declines,
      count(*) FILTER(WHERE status='timed_out')::int AS timeouts,
      count(*) FILTER(WHERE attempt_no>1)::int AS reassignments,
      count(*) FILTER(WHERE status='failed_offline' AND EXISTS(SELECT 1 FROM assignments r
        WHERE r.incident_id=a.incident_id AND r.attempt_no>a.attempt_no))::int AS "offlineRecoveries"
    FROM assignments a WHERE incident_id=ANY($1::uuid[])`,
    [incidentIds],
  );
  const failures = wrong.rows.map((row) => row.detail);
  const timings: number[] = [];
  const decisions: number[] = [];
  for (const row of rows) {
    if (row.missing_events)
      failures.push(`Missing event sequence for ${row.id}`);
    if (!["resolved", "cancelled", "unmatched"].includes(row.status)) {
      const events = await pool.query<{ type: string; created_at: Date }>(
        "SELECT type,created_at FROM incident_events WHERE incident_id=$1 ORDER BY seq",
        [row.id],
      );
      failures.push(
        `Incident ${row.id} ended in ${row.status}: ${events.rows.map((event) => `${event.type}@${event.created_at.toISOString()}`).join(", ")}`,
      );
    }
    if (row.latency_ms === null)
      failures.push(`No decided assignment for ${row.id}`);
    else decisions.push(row.latency_ms);
    const dropped = offline.get(row.id);
    if (dropped !== undefined) {
      if (!row.offline_offer)
        failures.push(`No replacement offer after disconnect for ${row.id}`);
      else timings.push(row.offline_offer.getTime() - dropped);
    }
  }
  if (rows.length !== incidentIds.length)
    failures.push("Some submitted incidents were not found");
  return {
    incidents: rows.length,
    latencyMs: {
      p50: percentile(decisions, 0.5),
      p95: percentile(decisions, 0.95),
      p99: percentile(decisions, 0.99),
    },
    offlineReassignmentMs: timings,
    ...counts.rows[0],
    violations: failures,
  };
}
