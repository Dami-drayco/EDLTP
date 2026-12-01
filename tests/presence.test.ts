import { writeFileSync } from "node:fs";
import { WebSocket } from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { buildApi } from "../apps/api/src/app.js";
import { buildGateway } from "../apps/gateway/src/app.js";
import {
  candidateQuery,
  findCandidates,
  hasCapabilities,
  searchRings,
  type Candidate,
} from "../packages/db/src/candidates.js";
import { connect } from "../packages/db/src/connections.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { seed } from "../packages/db/src/seed.js";
import { presenceStore } from "../packages/db/src/presence.js";
import { loadConfig } from "../packages/shared/src/config.js";

const config = loadConfig();
const db = connect(config, "test");
const admin = administrator(config, "dispatch_test");
const api = buildApi(config, "test");
const gateway = buildGateway(config, "test");
let gatewayAddress: string;
let token: string;
let unit: string;
async function cleanup() {
  await admin.query(`BEGIN;
    ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
    TRUNCATE users, incident_types, audit_log, location_breadcrumbs RESTART IDENTITY CASCADE;
    ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
    COMMIT;`);
  await db.redis.flushdb();
}
beforeAll(async () => {
  await migrate(config, "dispatch_test");
  await admin.connect();
  gatewayAddress = await gateway.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(async () => {
  await cleanup();
  await seed(db.pool, config.DEMO_PASSWORD);
  const result = await api.inject({
    method: "POST",
    url: "/auth/login",
    payload: {
      email: "responder1@dispatch.example.test",
      password: config.DEMO_PASSWORD,
    },
  });
  expect(result.statusCode).toBe(200);
  token = z
    .object({ accessToken: z.string() })
    .parse(result.json()).accessToken;
  const row = await db.pool.query<{ id: string }>(
    "SELECT id FROM responders WHERE unit_code='AMBULANCE-1'",
  );
  unit = z.uuid().parse(row.rows[0]?.id);
});
afterEach(cleanup);
afterAll(async () => {
  await gateway.close();
  await api.close();
  await Promise.all([admin.end(), db.close()]);
});

it("expands rings until five eligible units and checks the capability subset", async () => {
  expect(hasCapabilities(["oxygen", "als"], ["oxygen"])).toBe(true);
  expect(hasCapabilities(["oxygen"], ["oxygen", "als"])).toBe(false);
  expect(hasCapabilities([], [])).toBe(true);
  const candidate: Candidate = {
    id: crypto.randomUUID(),
    capabilities: [],
    distanceM: 1,
    locationAgeS: 1,
    idleMinutes: 1,
  };
  const visited: number[] = [];
  const result = await searchRings(async (radius) => {
    visited.push(radius);
    return radius >= 20000
      ? Array.from({ length: 5 }, () => candidate)
      : [candidate];
  });
  expect(result.radius).toBe(20000);
  expect(visited).toEqual([3000, 8000, 20000]);
});

it("ingests authenticated location frames, rejects older positions and flushes the latest", async () => {
  const headers = { authorization: `Bearer ${token}` };
  const on = await api.inject({
    method: "PUT",
    url: "/responders/me/availability",
    headers,
    payload: { available: true },
  });
  expect(on.statusCode).toBe(200);
  expect((await api.inject({ url: "/responders", headers })).statusCode).toBe(
    403,
  );
  const ticketResponse = await api.inject({
    method: "POST",
    url: "/auth/ws-ticket",
    headers,
  });
  expect(ticketResponse.statusCode).toBe(200);
  const { ticket } = z
    .object({ ticket: z.string() })
    .parse(ticketResponse.json());
  const ws = new WebSocket(gatewayAddress.replace("http", "ws") + "/ws");
  try {
    await new Promise<void>((resolve, reject) => {
      ws.on("error", reject);
      ws.once("open", () => ws.send(JSON.stringify({ type: "auth", ticket })));
      ws.once("message", (raw) => {
        expect(JSON.parse(raw.toString())).toEqual({ type: "authenticated" });
        const base = { type: "loc", heading: 25, speed: 10, accuracy: 3 };
        ws.send(JSON.stringify({ ...base, lat: 6.5, lng: 3.5, locSeq: 2 }));
        ws.send(JSON.stringify({ ...base, lat: 6.7, lng: 3.7, locSeq: 1 }));
        ws.send(JSON.stringify({ type: "ping" }));
        ws.once("message", (pong) => {
          expect(JSON.parse(pong.toString())).toEqual({ type: "pong" });
          resolve();
        });
      });
    });
    expect(await db.redis.ttl(`presence:${unit}`)).toBeGreaterThan(0);
    expect(await db.redis.ttl(`presence:${unit}`)).toBeLessThanOrEqual(15);
    expect(await db.redis.geopos("responder:geo", unit)).toHaveLength(1);
    await presenceStore(db.pool, db.redis, 15).flush();
    const result = await db.pool.query(
      "SELECT conn_state,status,ST_X(location::geometry) AS lng,ST_Y(location::geometry) AS lat FROM responders WHERE id=$1",
      [unit],
    );
    expect(result.rows[0]).toEqual({
      conn_state: "connected",
      status: "available",
      lat: 6.5,
      lng: 3.5,
    });
    const candidates = await findCandidates(
      db.pool,
      { lat: 6.5, lng: 3.5, kind: "ambulance" },
      3000,
      ["oxygen"],
      [],
      50,
    );
    expect(candidates.map((candidate) => candidate.id)).toContain(unit);
    expect(
      await findCandidates(
        db.pool,
        { lat: 6.5, lng: 3.5, kind: "ambulance" },
        3000,
        ["oxygen"],
        [unit],
        50,
      ),
    ).toEqual([]);
    expect(
      await findCandidates(
        db.pool,
        { lat: 6.5, lng: 3.5, kind: "ambulance" },
        3000,
        ["missing"],
        [],
        50,
      ),
    ).toEqual([]);
  } finally {
    ws.terminate();
  }
});

it("uses a GiST nearest-neighbor index on 20,000 responders", async () => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO responders(unit_code,kind,capabilities,status,conn_state,location,location_updated_at,last_seen_at)
      SELECT 'PLAN-'||i,'ambulance',ARRAY['oxygen'],'available','connected',
        ST_MakePoint(3.39+(i%200)*0.001,6.45+(i/200)*0.001)::geography,now(),now()
      FROM generate_series(1,20000) i`);
    await client.query("ANALYZE responders");
    const plans: string[] = [];
    for (const radius of [3000, 8000, 20000, 50000]) {
      const { rows } = await client.query<{ "QUERY PLAN": string }>(
        "EXPLAIN (ANALYZE, BUFFERS) " + candidateQuery,
        [3.45, 6.48, radius, "ambulance", ["oxygen"], [], 50],
      );
      plans.push(
        radius + " m ring\n" + rows.map((row) => row["QUERY PLAN"]).join("\n"),
      );
    }
    const plan = plans.join("\n\n");
    expect(plan).toMatch(/Index Scan using responders_location_gix/);
    expect(plan).toMatch(/Order By:.*<->/);
    if (process.env.WRITE_SPATIAL_PLAN === "1")
      writeFileSync(
        "docs/spatial-query.md",
        "# Spatial query verification\n\nPostgreSQL remains the assignment authority because its conditional writes and unique indexes enforce claims transactionally. Redis GEO holds hot positions. The plan below executes the production query over 20,000 synthetic units.\n\n```text\n" +
          plan +
          "\n```\n",
      );
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}, 15000);
