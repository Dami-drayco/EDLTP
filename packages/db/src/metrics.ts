import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

const bounds = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10] as const;
function metric(
  name: string,
  kind: "gauge" | "counter" | "histogram",
  body: string[],
) {
  return [`# TYPE ${name} ${kind}`, ...body];
}

export function registerMetrics(
  app: FastifyInstance,
  pool: Pool,
  local: () => { connections: number; locations: number } = () => ({
    connections: 0,
    locations: 0,
  }),
) {
  app.get("/metrics", async (request, reply) => {
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip))
      return reply.code(404).send({ error: "Not found" });
    const [assignment, outbox] = await Promise.all([
      pool.query<{
        offers: number;
        declines: number;
        timeouts: number;
        first_count: number;
        first_sum: number;
        buckets: number[];
      }>(
        `
        WITH samples AS (
          SELECT a.status,a.attempt_no,EXTRACT(epoch FROM a.offered_at-i.created_at)::float8 AS seconds
          FROM assignments a JOIN incidents i ON i.id=a.incident_id
        ), totals AS (
          SELECT count(*)::int AS offers,
            count(*) FILTER(WHERE status='declined')::int AS declines,
            count(*) FILTER(WHERE status='timed_out')::int AS timeouts,
            count(*) FILTER(WHERE attempt_no=1)::int AS first_count,
            COALESCE(sum(seconds) FILTER(WHERE attempt_no=1),0) AS first_sum
          FROM samples
        )
        SELECT totals.*, ARRAY(
          SELECT (SELECT count(*)::int FROM samples WHERE attempt_no=1 AND seconds<=b.bound)
          FROM unnest($1::float8[]) WITH ORDINALITY b(bound,ord) ORDER BY b.ord
        ) AS buckets FROM totals`,
        [bounds],
      ),
      pool.query<{ lag: number }>(
        "SELECT COALESCE(EXTRACT(epoch FROM clock_timestamp()-min(created_at)),0)::float8 AS lag FROM incident_events WHERE published_at IS NULL",
      ),
    ]);
    const row = assignment.rows[0];
    const current = local();
    const name = "edltp_match_decision_seconds";
    const output = [
      ...metric(name, "histogram", [
        ...bounds.map(
          (bound, index) =>
            `${name}_bucket{le="${bound}"} ${row?.buckets[index] ?? 0}`,
        ),
        `${name}_bucket{le="+Inf"} ${row?.first_count ?? 0}`,
        `${name}_count ${row?.first_count ?? 0}`,
        `${name}_sum ${row?.first_sum ?? 0}`,
      ]),
      ...metric("edltp_offers_total", "counter", [
        `edltp_offers_total ${row?.offers ?? 0}`,
      ]),
      ...metric("edltp_declines_total", "counter", [
        `edltp_declines_total ${row?.declines ?? 0}`,
      ]),
      ...metric("edltp_timeouts_total", "counter", [
        `edltp_timeouts_total ${row?.timeouts ?? 0}`,
      ]),
      ...metric("edltp_outbox_lag_seconds", "gauge", [
        `edltp_outbox_lag_seconds ${outbox.rows[0]?.lag ?? 0}`,
      ]),
      ...metric("edltp_websocket_connections", "gauge", [
        `edltp_websocket_connections ${current.connections}`,
      ]),
      ...metric("edltp_locations_ingested_total", "counter", [
        `edltp_locations_ingested_total ${current.locations}`,
      ]),
    ];
    return reply
      .type("text/plain; version=0.0.4; charset=utf-8")
      .send(output.join("\n") + "\n");
  });
}
