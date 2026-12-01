import { setTimeout as wait } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import {
  answerOffer,
  incidentAction,
  matchIncident,
  timeoutOffer,
} from "../packages/db/src/dispatch.js";
import { connect } from "../packages/db/src/connections.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { seed } from "../packages/db/src/seed.js";
import { loadConfig } from "../packages/shared/src/config.js";
import { actorSchema } from "../packages/shared/src/auth.js";
import { scoreCandidate } from "../packages/shared/src/scoring.js";
import { canTransition, machines } from "../packages/shared/src/transitions.js";
import { buildWorker } from "../apps/worker/src/app.js";
import { buildApi } from "../apps/api/src/app.js";

const config = loadConfig();
const db = connect(config, "test");
const admin = administrator(config, "dispatch_test");
let responder: z.infer<typeof actorSchema>;
let dispatcher: z.infer<typeof actorSchema>;
let responderId: string;

async function clean(all = false) {
  await admin.query(`BEGIN;
    ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
    TRUNCATE incidents,audit_log,location_breadcrumbs,channel_cursors${all ? ",users,incident_types" : ""} RESTART IDENTITY CASCADE;
    ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
    COMMIT;`);
  await db.redis.flushdb();
}

beforeAll(async () => {
  await migrate(config, "dispatch_test");
  await admin.connect();
  await clean(true);
  await seed(db.pool, config.DEMO_PASSWORD);
  const actor = async (email: string) => {
    const { rows } = await db.pool.query(
      'SELECT id,role,display_name AS "displayName" FROM users WHERE email=$1',
      [email + "@dispatch.example.test"],
    );
    return actorSchema.parse(rows[0]);
  };
  responder = await actor("responder1");
  dispatcher = await actor("dispatcher1");
  responderId = z
    .uuid()
    .parse(
      (
        await db.pool.query("SELECT id FROM responders WHERE user_id=$1", [
          responder.id,
        ])
      ).rows[0]?.id,
    );
});
afterAll(async () => {
  await clean(true);
  await Promise.all([admin.end(), db.close()]);
});

async function prepare(unitCount: number, incidents: number) {
  await clean();
  await db.pool.query(
    "UPDATE responders SET status='offline',conn_state='disconnected',last_seen_at=NULL",
  );
  if (unitCount > 1) {
    await db.pool.query(
      `INSERT INTO responders(unit_code,kind,capabilities,status,conn_state,location,location_updated_at,last_seen_at)
      SELECT 'RACE-'||i,'ambulance',ARRAY['oxygen'],'available','connected',ST_MakePoint(3.4+i*.0001,6.45)::geography,
        clock_timestamp(),clock_timestamp()
      FROM generate_series(1,$1::int-1) i
      ON CONFLICT(unit_code) DO UPDATE SET status='available',conn_state='connected',
        location_updated_at=clock_timestamp(),last_seen_at=clock_timestamp()`,
      [unitCount],
    );
  }
  await db.pool.query(
    `UPDATE responders SET status='available',conn_state='connected',capabilities=ARRAY['oxygen'],
    location=ST_MakePoint(3.4,6.45)::geography,location_updated_at=clock_timestamp(),last_seen_at=clock_timestamp() WHERE id=$1`,
    [responderId],
  );
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO incidents(requester_id,type_code,severity,location)
    SELECT users.id,'medical_cardiac',3,ST_MakePoint(3.4,6.45)::geography
    FROM users CROSS JOIN generate_series(1,$1::int)
    WHERE email='requester1@dispatch.example.test' RETURNING incidents.id`,
    [incidents],
  );
  expect(rows).toHaveLength(incidents);
  return rows.map((row) => row.id);
}
async function invariants() {
  const { rows } = await db.pool.query(`WITH live AS (
    SELECT responder_id,incident_id FROM assignments WHERE status IN ('offered','accepted','en_route','on_scene')
  )
  SELECT responder_id AS id FROM live GROUP BY responder_id HAVING count(*)>1
  UNION ALL SELECT incident_id FROM live GROUP BY incident_id HAVING count(*)>1`);
  expect(rows).toEqual([]);
}
const ctx = () => ({ actor: responder, correlationId: crypto.randomUUID() });
async function firstOffer() {
  const [incident] = await prepare(1, 1);
  const offer = await matchIncident(db.pool, z.uuid().parse(incident), 20);
  if (!offer) throw new Error("Fixture produced no offer");
  return offer;
}
async function repeat(run: (iteration: number) => Promise<void>) {
  for (let index = 0; index < 100; index++) {
    await run(index);
    await invariants();
  }
  await clean();
}

it(
  "a: 100 iterations, two simultaneous incidents and one responder",
  async () =>
    repeat(async () => {
      const ids = await prepare(1, 2);
      expect(
        (
          await Promise.all(ids.map((id) => matchIncident(db.pool, id, 20)))
        ).filter(Boolean),
      ).toHaveLength(1);
    }),
  60000,
);
it(
  "b: 100 iterations, 50 simultaneous incidents and 10 responders",
  async () =>
    repeat(async () => {
      const ids = await prepare(10, 50);
      expect(
        (
          await Promise.all(ids.map((id) => matchIncident(db.pool, id, 20)))
        ).filter(Boolean),
      ).toHaveLength(10);
    }),
  120000,
);
it(
  "c: 100 iterations of accept competing with timeout",
  async () =>
    repeat(async (index) => {
      const offer = await firstOffer();
      const interval =
        index % 2 === 0 ? "interval '-1 millisecond'" : "interval '5 seconds'";
      await db.pool.query(
        `UPDATE assignments SET expires_at=clock_timestamp()+${interval} WHERE id=$1`,
        [offer.id],
      );
      const results = await Promise.allSettled([
        answerOffer(db.pool, offer.id, "accepted", ctx(), crypto.randomUUID()),
        timeoutOffer(db.pool, offer.id),
      ]);
      expect(
        results.filter(
          (result) => result.status === "fulfilled" && result.value,
        ),
      ).toHaveLength(1);
      const end = await db.pool.query(
        "SELECT status FROM assignments WHERE id=$1",
        [offer.id],
      );
      expect(end.rows[0]?.status).toBe(
        index % 2 === 0 ? "timed_out" : "accepted",
      );
    }),
  60000,
);
it(
  "d: 100 iterations of decline competing with dispatcher reassign",
  async () =>
    repeat(async () => {
      const offer = await firstOffer();
      const results = await Promise.allSettled([
        answerOffer(db.pool, offer.id, "declined", ctx(), crypto.randomUUID()),
        incidentAction(db.pool, offer.incident_id, "reassign", {
          actor: dispatcher,
          reason: "Synthetic dispatch test",
          correlationId: crypto.randomUUID(),
        }),
      ]);
      expect(results[1]?.status).toBe("fulfilled");
      const end = await db.pool.query(
        "SELECT status FROM assignments WHERE id=$1",
        [offer.id],
      );
      expect(["declined", "cancelled"]).toContain(end.rows[0]?.status);
    }),
  60000,
);
it(
  "e: 100 iterations of connection loss racing with accept",
  async () =>
    repeat(async () => {
      const offer = await firstOffer();
      await db.redis.set(`presence:${responderId}`, "1", "EX", 15);
      await Promise.all([
        answerOffer(db.pool, offer.id, "accepted", ctx(), crypto.randomUUID()),
        (async () => {
          await db.redis.del(`presence:${responderId}`);
          await db.pool.query(
            "UPDATE responders SET conn_state='degraded' WHERE id=$1",
            [responderId],
          );
        })(),
      ]);
      const end = await db.pool.query(
        "SELECT status,conn_state FROM responders WHERE id=$1",
        [responderId],
      );
      expect(end.rows[0]).toEqual({ status: "busy", conn_state: "degraded" });
    }),
  60000,
);
it(
  "f: 100 iterations of duplicate accept with the same key",
  async () =>
    repeat(async () => {
      const offer = await firstOffer();
      const key = crypto.randomUUID();
      const results = await Promise.all([
        answerOffer(db.pool, offer.id, "accepted", ctx(), key),
        answerOffer(db.pool, offer.id, "accepted", ctx(), key),
      ]);
      expect(results.map((result) => result.replayed).sort()).toEqual([
        false,
        true,
      ]);
      const events = await db.pool.query(
        "SELECT 1 FROM incident_events WHERE incident_id=$1 AND type='assignment.accepted'",
        [offer.incident_id],
      );
      expect(events.rowCount).toBe(1);
    }),
  60000,
);

it("runs the queue end-to-end, handles idempotent incident creation and automatically rematches timeout", async () => {
  await prepare(2, 0);
  const runtime = { ...config, OFFER_TIMEOUT_SECONDS: 1 };
  const worker = buildWorker(runtime, "test");
  const api = buildApi(runtime, "test");
  try {
    const response = await api.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "requester1@dispatch.example.test",
        password: config.DEMO_PASSWORD,
      },
    });
    expect(response.statusCode).toBe(200);
    const { accessToken } = z
      .object({ accessToken: z.string() })
      .parse(response.json());
    const headers = {
      authorization: `Bearer ${accessToken}`,
      "idempotency-key": crypto.randomUUID(),
    };
    const payload = { typeCode: "medical_cardiac", lat: 6.45, lng: 3.4 };
    const request = () =>
      api.inject({ method: "POST", url: "/incidents", headers, payload });
    const [first, second] = await Promise.all([request(), request()]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
    const id = z.object({ id: z.uuid() }).parse(first.json()).id;
    expect(second.json()).toMatchObject({ id });
    const deadline = Date.now() + 6000;
    let attempts: { status: string; responder_id: string }[] = [];
    while (Date.now() < deadline) {
      const result = await db.pool.query<{
        status: string;
        responder_id: string;
      }>(
        "SELECT status,responder_id FROM assignments WHERE incident_id=$1 ORDER BY attempt_no",
        [id],
      );
      attempts = result.rows;
      if (attempts.length >= 2) break;
      await wait(20);
    }
    expect(attempts.map((a) => a.status)).toEqual(["timed_out", "offered"]);
    expect(attempts[0]?.responder_id).not.toBe(attempts[1]?.responder_id);
    await invariants();
  } finally {
    await api.close();
    await worker.close();
    await clean();
  }
}, 10000);

it("scores distance, freshness, capabilities and idle time using both exact weight sets", () => {
  const candidate = {
    distanceM: 1500,
    locationAgeS: 15,
    idleMinutes: 15,
    capabilities: ["oxygen"],
  };
  expect(scoreCandidate(candidate, ["oxygen", "als"], 3000, 2)).toMatchObject({
    score: 50,
  });
  expect(scoreCandidate(candidate, ["oxygen", "als"], 3000, 3)).toMatchObject({
    score: 50,
  });
  expect(
    scoreCandidate(
      { ...candidate, idleMinutes: 30 },
      ["oxygen", "als"],
      3000,
      3,
    ).score,
  ).toBe(50);
});

it("validates every incident, assignment and responder state pair for system transitions", () => {
  for (const name of ["incident", "assignment", "responder"] as const) {
    const transitions: Readonly<Record<string, readonly string[]>> =
      machines[name];
    for (const from of Object.keys(transitions)) {
      for (const to of Object.keys(transitions)) {
        if (name === "incident")
          expect(
            canTransition(
              name,
              from as keyof typeof machines.incident,
              to as keyof typeof machines.incident,
              "system",
            ),
          ).toBe(transitions[from]?.includes(to));
        if (name === "assignment")
          expect(
            canTransition(
              name,
              from as keyof typeof machines.assignment,
              to as keyof typeof machines.assignment,
              "system",
            ),
          ).toBe(transitions[from]?.includes(to));
        if (name === "responder")
          expect(
            canTransition(
              name,
              from as keyof typeof machines.responder,
              to as keyof typeof machines.responder,
              "system",
            ),
          ).toBe(transitions[from]?.includes(to));
      }
    }
  }
  expect(canTransition("incident", "on_scene", "cancelled", "requester")).toBe(
    false,
  );
  expect(canTransition("assignment", "offered", "accepted", "dispatcher")).toBe(
    false,
  );
});
