import { setTimeout as wait } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { buildGateway } from "../apps/gateway/src/app.js";
import { buildApi } from "../apps/api/src/app.js";
import { digest, opaqueToken } from "../apps/api/src/auth/tokens.js";
import { loadConfig } from "../packages/shared/src/config.js";
import { ReconnectingSocket } from "../packages/shared/src/reconnecting-socket.js";
import {
  relayTopic,
  type SequencedEvent,
} from "../packages/shared/src/protocol.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { connect } from "../packages/db/src/connections.js";
import { seed } from "../packages/db/src/seed.js";
import { readReplay, relayOutbox } from "../packages/db/src/outbox.js";

const config = loadConfig();
const db = connect(config, "test");
const admin = administrator(config, "dispatch_test");
const api = buildApi(config, "test");
const gateway = buildGateway(config, "test");
let address: string;
let accessToken: string;
let incident: string;
let owner: string;
let requesterActor: { id: string; role: "requester"; displayName: string };
const clients = new Set<ReconnectingSocket>();

async function clear() {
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
  address =
    (await gateway.listen({ host: "127.0.0.1", port: 0 })).replace(
      "http:",
      "ws:",
    ) + "/ws";
});
beforeEach(async () => {
  await clear();
  await seed(db.pool, config.DEMO_PASSWORD);
  const result = await api.inject({
    method: "POST",
    url: "/auth/login",
    payload: {
      email: "requester1@dispatch.example.test",
      password: config.DEMO_PASSWORD,
    },
  });
  expect(result.statusCode).toBe(200);
  ({ accessToken, actor: requesterActor } = z
    .object({
      accessToken: z.string(),
      actor: z.object({
        id: z.uuid(),
        role: z.literal("requester"),
        displayName: z.string(),
      }),
    })
    .parse(result.json()));
  owner = requesterActor.id;
  const row = await db.pool.query<{ id: string }>(
    `INSERT INTO incidents(requester_id,type_code,severity,location)
    VALUES($1,'medical_general',2,ST_MakePoint(3.4,6.45)::geography) RETURNING id`,
    [owner],
  );
  incident = z.uuid().parse(row.rows[0]?.id);
});
afterEach(async () => {
  for (const client of clients) client.stop();
  clients.clear();
  await clear();
});
afterAll(async () => {
  await gateway.close();
  await api.close();
  await Promise.all([admin.end(), db.close()]);
});

async function ticket() {
  const response = await api.inject({
    method: "POST",
    url: "/auth/ws-ticket",
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(response.statusCode).toBe(200);
  return z.object({ ticket: z.string() }).parse(response.json()).ticket;
}
const channel = () => `incident:${incident}`;
async function append(count: number) {
  await db.pool.query(
    `WITH moved AS (
    UPDATE incidents SET event_seq=event_seq+$2::int WHERE id=$1 RETURNING event_seq
  )
  INSERT INTO incident_events(incident_id,seq,type,payload)
  SELECT $1,seq,'incident.test',jsonb_build_object('number',seq)
  FROM moved CROSS JOIN LATERAL generate_series(event_seq-$2+1,event_seq) seq`,
    [incident, count],
  );
}
async function snapshot(ch: string) {
  expect(ch).toBe(channel());
  const result = await api.inject({
    url: `/incidents/${incident}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(result.statusCode).toBe(200);
  return z.object({ asOfSeq: z.number() }).parse(result.json()).asOfSeq;
}
async function until(predicate: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end)
      throw new Error("Timed out waiting for real WebSocket");
    await wait(10);
  }
}
function collector(
  overrides: Partial<ConstructorParameters<typeof ReconnectingSocket>[0]> = {},
) {
  const events: SequencedEvent[] = [];
  const errors: unknown[] = [];
  const states: string[] = [];
  let socket: WebSocket | undefined;
  const client = new ReconnectingSocket({
    url: address,
    ticket,
    refresh: async () => {},
    snapshot,
    onEvent: (event) => {
      if ("seq" in event) events.push(event);
    },
    onState: (state) => states.push(state),
    onError: (error) => errors.push(error),
    socket: (url) => (socket = new WebSocket(url)),
    ...overrides,
  });
  clients.add(client);
  return {
    client,
    events,
    states,
    errors,
    disconnect: () => socket?.close(4001),
  };
}

it("resumes over real sockets without any gaps and drops duplicate Redis publications", async () => {
  let reconnect = () => {};
  const gate = new Promise<void>((resolve) => {
    reconnect = resolve;
  });
  let attempts = 0;
  const observed = collector({
    ticket: async () => {
      if (++attempts > 1) await gate;
      return ticket();
    },
  });
  observed.client.watch(channel());
  observed.client.start();
  await until(() => observed.states.at(-1) === "live");
  await append(2);
  await Promise.all([
    relayOutbox(db.pool, db.redis),
    relayOutbox(db.pool, db.redis),
  ]);
  await until(() => observed.events.length === 2);
  observed.disconnect();
  await until(() => observed.states.at(-1) === "reconnecting");
  await append(3);
  await relayOutbox(db.pool, db.redis);
  reconnect();
  await until(() => observed.events.length === 5);
  const replay = await readReplay(db.pool, channel(), 3, 10);
  for (const item of replay)
    await db.redis.publish(
      relayTopic(db.redis.options.db),
      JSON.stringify(item),
    );
  await append(1);
  await relayOutbox(db.pool, db.redis);
  await until(() => observed.events.length === 6);
  expect(observed.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(observed.errors).toEqual([]);
  const stats = await db.pool.query(
    "SELECT count(*)::int AS count FROM incident_events WHERE published_at IS NOT NULL",
  );
  expect(stats.rows[0]).toEqual({ count: 6 });
});

it("requires a real REST snapshot when the replay window is exceeded", async () => {
  await append(513);
  const reads: number[] = [];
  const observed = collector({
    snapshot: async (ch) => {
      const n = await snapshot(ch);
      reads.push(n);
      return n;
    },
  });
  observed.client.watch(channel());
  observed.client.start();
  await until(() => reads.length === 1 && observed.states.at(-1) === "live");
  expect(reads).toEqual([513]);
  expect(observed.events).toEqual([]);
  await append(1);
  for (const event of await readReplay(db.pool, channel(), 513, 10)) {
    await db.redis.publish(
      relayTopic(db.redis.options.db),
      JSON.stringify(event),
    );
  }
  await until(() => observed.events.length === 1);
  expect(observed.events[0]?.seq).toBe(514);
});

it("rejects a requester subscribing to dispatch and another requester incident", async () => {
  const forbidden = collector({ snapshot: async () => 0 });
  forbidden.client.watch("dispatch:all");
  forbidden.client.watch(`incident:${crypto.randomUUID()}`);
  forbidden.client.start();
  await until(() => forbidden.errors.length === 2);
  expect(forbidden.errors.map((error) => String(error))).toEqual([
    "Error: FORBIDDEN",
    "Error: FORBIDDEN",
  ]);
});

it("refreshes authentication after a live socket access token expires", async () => {
  const short = opaqueToken();
  await db.redis.set(
    `ws-ticket:${digest(short)}`,
    JSON.stringify({
      actor: requesterActor,
      expiresAt: Math.floor(Date.now() / 1000) + 2,
    }),
    "EX",
    5,
  );
  let tickets = 0;
  let refreshed = 0;
  const observed = collector({
    ticket: async () => (++tickets === 1 ? short : ticket()),
    refresh: async () => {
      refreshed++;
    },
  });
  observed.client.watch(channel());
  observed.client.start();
  await until(() => refreshed === 1 && observed.states.at(-1) === "live");
  expect(tickets).toBe(2);
  expect(observed.errors).toEqual([]);
}, 10000);

it("separates native development and test Pub/Sub topics", () => {
  expect(relayTopic(0)).toBe("edltp:events:0");
  expect(relayTopic(1)).toBe("edltp:events:1");
  expect(relayTopic(0)).not.toBe(relayTopic(1));
});
