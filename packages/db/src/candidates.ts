import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { coordinates, responderKind } from "../../shared/src/location.js";

export const radii = [3000, 8000, 20000, 50000] as const;
const incidentSchema = coordinates.extend({ kind: responderKind });
type Incident = z.infer<typeof incidentSchema>;
const resultSchema = z.array(
  z.object({
    id: z.uuid(),
    capabilities: z.array(z.string()),
    distanceM: z.number().nonnegative(),
    locationAgeS: z.number().nonnegative(),
    idleMinutes: z.number().nonnegative(),
  }),
);
export type Candidate = z.infer<typeof resultSchema>[number];
export const candidateQuery = `
SELECT id, capabilities,
  ST_Distance(location, ST_MakePoint($1,$2)::geography) AS "distanceM",
  GREATEST(0, EXTRACT(epoch FROM now()-location_updated_at))::float8 AS "locationAgeS",
  COALESCE(GREATEST(0, EXTRACT(epoch FROM now()-last_completed_at))/60,30)::float8 AS "idleMinutes"
FROM responders
WHERE ST_DWithin(location, ST_MakePoint($1,$2)::geography, $3)
  AND kind=$4 AND status='available' AND conn_state='connected'
  AND last_seen_at > now()-interval '15 seconds'
  AND location_updated_at IS NOT NULL AND capabilities @> $5::text[]
  AND id <> ALL($6::uuid[])
ORDER BY location <-> ST_MakePoint($1,$2)::geography
LIMIT $7`;

export async function findCandidates(
  db: Pool | PoolClient,
  incident: Incident,
  radiusMeters: number,
  requiredCapabilities: readonly string[],
  excludeResponderIds: readonly string[],
  limit: number,
) {
  const point = incidentSchema.parse(incident);
  const { rows } = await db.query(candidateQuery, [
    point.lng,
    point.lat,
    radiusMeters,
    point.kind,
    requiredCapabilities,
    excludeResponderIds,
    limit,
  ]);
  return resultSchema.parse(rows);
}
export function hasCapabilities(
  actual: readonly string[],
  required: readonly string[],
) {
  return required.every((item) => actual.includes(item));
}
export async function searchRings(
  find: (radius: number) => Promise<Candidate[]>,
) {
  let candidates: Candidate[] = [];
  for (const radius of radii) {
    candidates = await find(radius);
    if (candidates.length >= 5) return { radius, candidates };
  }
  return { radius: 50000, candidates };
}
