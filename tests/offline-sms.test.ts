import { WebSocket } from "ws";
import { buildGateway } from "../apps/gateway/src/app.js";
import { issueTicket } from "../apps/api/src/auth/tokens.js";
import { presenceStore } from "../packages/db/src/presence.js";
import { setTimeout as wait } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { buildSms } from "../apps/sms-sim/src/app.js";
import { buildWorker } from "../apps/worker/src/app.js";
import { loadConfig } from "../packages/shared/src/config.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { connect } from "../packages/db/src/connections.js";
import { seed } from "../packages/db/src/seed.js";
import { answerOffer, matchIncident } from "../packages/db/src/dispatch.js";
import { inspectPresence } from "../packages/db/src/watchdog.js";
import { actorSchema } from "../packages/shared/src/auth.js";
import { decryptSms, smsRequestSignature } from "../packages/shared/src/sms.js";

const config = loadConfig();
const db = connect(config, "test");
const admin = administrator(config, "dispatch_test");
let sms: ReturnType<typeof buildSms>;
let runtime: typeof config;

async function cleanup() {
  await admin.query(`BEGIN;
    ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
    TRUNCATE users,incident_types,audit_log,location_breadcrumbs,channel_cursors RESTART IDENTITY CASCADE;
    ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
    COMMIT;`);
  await db.redis.flushdb();
}
beforeAll(async () => {
  await migrate(config, "dispatch_test");
  await admin.connect();
});
beforeEach(async () => {
  await cleanup();
  await seed(db.pool, config.DEMO_PASSWORD);
  sms = buildSms(config, "test");
  const address = await sms.listen({ host: "127.0.0.1", port: 0 });
  runtime = { ...config, SMS_SIM_PORT: Number(new URL(address).port) };
});
afterEach(async () => {
  await sms.close();
  await cleanup();
});
afterAll(async () => {
  await Promise.all([admin.end(), db.close()]);
});

async function setup() {
  await db.pool
    .query(`UPDATE responders SET status='available',conn_state='connected',capabilities=ARRAY['oxygen'],
    location_updated_at=clock_timestamp(),last_seen_at=clock_timestamp()
    WHERE unit_code IN ('AMBULANCE-1','AMBULANCE-4')`);
  const { rows } = await db.pool.query<{
    id: string;
  }>(`INSERT INTO incidents(requester_id,type_code,severity,location)
    SELECT id,'medical_cardiac',3,ST_MakePoint(3.391,6.451)::geography FROM users WHERE email='requester1@dispatch.example.test'
    RETURNING id`);
  const incident = z.uuid().parse(rows[0]?.id);
  const offer = await matchIncident(
    db.pool,
    incident,
    config.OFFER_TIMEOUT_SECONDS,
  );
  if (!offer) throw new Error("Expected a matched responder");
  return offer;
}
async function offerLink(assignment: string) {
  const {
    rows: [message],
  } = await db.pool.query<{ body: string; id: string }>(
    "SELECT id,body FROM sms_outbox WHERE assignment_id=$1 AND kind='offer'",
    [assignment],
  );
  if (!message) throw new Error("Offer SMS not queued");
  const body = decryptSms(message.body, config.SMS_SIGNING_SECRET);
  const link = z.url().parse(body.split(" ").at(-1));
  expect(message.body).not.toContain("/sms/r/");
  return { id: message.id, path: new URL(link).pathname };
}
async function ago(id: string, seconds: number) {
  await db.pool.query(
    "UPDATE responders SET last_seen_at=clock_timestamp()-$2*interval '1 second' WHERE id=$1",
    [id, seconds],
  );
}

it("queues exactly one fallback SMS across concurrent watchdog instances; confirm uses the same conditional offer command", async () => {
  const offer = await setup();
  await ago(offer.responder_id, 16);
  await Promise.all([
    inspectPresence(db.pool, runtime),
    inspectPresence(db.pool, runtime),
  ]);
  const check = await db.pool.query(
    "SELECT count(*)::int AS count FROM sms_outbox WHERE assignment_id=$1",
    [offer.id],
  );
  expect(check.rows[0]).toEqual({ count: 1 });
  const { id, path } = await offerLink(offer.id);
  const bad = await sms.inject({
    method: "POST",
    url: "/sms/send",
    payload: { id },
  });
  expect(bad.statusCode).toBe(401);
  const signature = smsRequestSignature(config.SMS_SIGNING_SECRET, id);
  expect(
    (
      await sms.inject({
        method: "POST",
        url: "/sms/send",
        headers: { "x-sms-signature": signature },
        payload: { id },
      })
    ).statusCode,
  ).toBe(204);
  expect((await sms.inject(path)).body).toContain('name="action"');
  const action = () =>
    sms.inject({ method: "POST", url: path, payload: { action: "accepted" } });
  const [first, second] = await Promise.all([action(), action()]);
  expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
  expect((await action()).statusCode).toBe(409);
  const result = await db.pool.query(
    "SELECT status FROM sms_outbox WHERE id=$1",
    [id],
  );
  expect(result.rows[0]).toEqual({ status: "clicked" });
});

it("rejects expired and tampered SMS links", async () => {
  const offer = await setup();
  await ago(offer.responder_id, 16);
  await inspectPresence(db.pool, runtime);
  const { id, path } = await offerLink(offer.id);
  await db.pool.query(
    "UPDATE sms_outbox SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [id],
  );
  expect((await sms.inject(path)).statusCode).toBe(410);
  expect(
    (
      await sms.inject({
        method: "POST",
        url: path,
        payload: { action: "declined" },
      })
    ).statusCode,
  ).toBe(410);
  const changed =
    path.slice(0, -5) + (path.at(-5) === "a" ? "b" : "a") + path.slice(-4);
  expect((await sms.inject(changed)).statusCode).toBe(404);
});

it("uses default watchdog stages and the real job queue to recover an offline assignment", async () => {
  const offer = await setup();
  const { rows } = await db.pool.query(
    `SELECT u.id,u.role,u.display_name AS "displayName"
    FROM users u JOIN responders r ON r.user_id=u.id WHERE r.id=$1`,
    [offer.responder_id],
  );
  await answerOffer(
    db.pool,
    offer.id,
    "accepted",
    { actor: actorSchema.parse(rows[0]), correlationId: crypto.randomUUID() },
    crypto.randomUUID(),
  );
  await ago(offer.responder_id, 31);
  await inspectPresence(db.pool, runtime);
  expect(
    (
      await db.pool.query("SELECT status FROM assignments WHERE id=$1", [
        offer.id,
      ])
    ).rows[0],
  ).toEqual({ status: "accepted" });
  expect(
    (
      await db.pool.query(
        "SELECT kind FROM sms_outbox WHERE assignment_id=$1",
        [offer.id],
      )
    ).rows[0],
  ).toEqual({ kind: "check_in" });
  const worker = buildWorker(runtime, "test");
  try {
    await ago(offer.responder_id, 61);
    const start = performance.now();
    let replacement: string | undefined;
    while (performance.now() - start < 8000) {
      const found = await db.pool.query<{ responder_id: string }>(
        "SELECT responder_id FROM assignments WHERE incident_id=$1 AND id<>$2 AND status='offered'",
        [offer.incident_id, offer.id],
      );
      replacement = found.rows[0]?.responder_id;
      if (replacement) break;
      await wait(20);
    }
    expect(replacement).toBeDefined();
    expect(replacement).not.toBe(offer.responder_id);
    expect(
      (
        await db.pool.query("SELECT status FROM assignments WHERE id=$1", [
          offer.id,
        ])
      ).rows[0],
    ).toEqual({ status: "failed_offline" });
    expect(
      (
        await db.pool.query(
          "SELECT status,conn_state FROM responders WHERE id=$1",
          [offer.responder_id],
        )
      ).rows[0],
    ).toEqual({ status: "offline", conn_state: "disconnected" });
    expect(
      (
        await db.pool.query(
          "SELECT status FROM sms_outbox WHERE assignment_id=$1",
          [offer.id],
        )
      ).rows[0],
    ).toEqual({ status: "sent" });
    console.log(
      JSON.stringify({
        scenario: "offline-rematch-after-threshold",
        milliseconds: Math.round(performance.now() - start),
      }),
    );
  } finally {
    await worker.close();
  }
}, 10000);

it("reassigns within 60 seconds when a responder disconnects immediately after a heartbeat", async () => {
  const offer = await setup();
  const { rows } = await db.pool.query(
    `
    SELECT u.id,u.role,u.display_name AS "displayName"
    FROM users u JOIN responders r ON r.user_id=u.id WHERE r.id=$1`,
    [offer.responder_id],
  );
  const actor = actorSchema.parse(rows[0]);
  await answerOffer(
    db.pool,
    offer.id,
    "accepted",
    { actor, correlationId: crypto.randomUUID() },
    crypto.randomUUID(),
  );
  const standby = await db.pool.query<{ id: string }>(
    `
    SELECT id FROM responders WHERE id<>$1 AND kind='ambulance' AND status='available' LIMIT 1`,
    [offer.responder_id],
  );
  const standbyId = z.uuid().parse(standby.rows[0]?.id);
  const worker = buildWorker(runtime, "test");
  const gateway = buildGateway(runtime, "test");
  const address = await gateway.listen({ host: "127.0.0.1", port: 0 });
  const lease = await issueTicket(db.redis, {
    actor,
    expiresAt: Math.floor(Date.now() / 1000) + 120,
  });
  const socket = new WebSocket(address.replace("http:", "ws:") + "/ws");
  const heartbeats = presenceStore(db.pool, db.redis, 15);
  let standbyPing: Promise<void> | undefined;
  const keepStandbyOnline = setInterval(() => {
    standbyPing ??= heartbeats.heartbeat(standbyId).finally(() => {
      standbyPing = undefined;
    });
  }, 3000);
  try {
    const disconnectedAt = await new Promise<number>((resolve, reject) => {
      socket.on("error", reject);
      socket.once("open", () =>
        socket.send(JSON.stringify({ type: "auth", ticket: lease.ticket })),
      );
      socket.on("message", (raw) => {
        const frame = z
          .object({ type: z.string() })
          .parse(JSON.parse(raw.toString()));
        if (frame.type === "authenticated")
          socket.send(JSON.stringify({ type: "ping" }));
        if (frame.type === "pong") {
          const started = performance.now();
          socket.terminate();
          resolve(started);
        }
      });
    });
    let offeredAt: number | undefined;
    while (performance.now() - disconnectedAt < 65000) {
      const found = await db.pool.query<{ delay: number }>(
        `
        SELECT extract(epoch FROM (a.offered_at-r.last_seen_at))::float8*1000 AS delay
        FROM assignments a CROSS JOIN responders r
        WHERE a.incident_id=$1 AND a.id<>$2 AND r.id=$3 ORDER BY a.attempt_no LIMIT 1`,
        [offer.incident_id, offer.id, offer.responder_id],
      );
      if (found.rows[0]) {
        offeredAt = performance.now() - disconnectedAt;
        console.log(
          JSON.stringify({
            scenario: "default-offline-deadline",
            msFromDisconnect: Math.round(offeredAt),
            msFromHeartbeat: Math.round(found.rows[0].delay),
          }),
        );
        break;
      }
      await wait(25);
    }
    expect(
      offeredAt,
      "No replacement offer within the measurement window",
    ).toBeDefined();
    expect(offeredAt).toBeLessThanOrEqual(60000);
  } finally {
    clearInterval(keepStandbyOnline);
    socket.terminate();
    await standbyPing;
    await gateway.close();
    await worker.close();
  }
}, 75000);
