import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { z } from "zod";
import type { Client } from "pg";
import { buildApi } from "../apps/api/src/app.js";
import { redeemTicket } from "../apps/api/src/auth/tokens.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { connect } from "../packages/db/src/connections.js";
import { seed } from "../packages/db/src/seed.js";
import { loadConfig } from "../packages/shared/src/config.js";

const config = loadConfig();
const authBody = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
});
let app: ReturnType<typeof buildApi>;
const db = connect(config, "test");
let admin: Client;

beforeAll(async () => {
  await migrate(config, "dispatch_test");
  await migrate(config, "dispatch_test");
  admin = administrator(config, "dispatch_test");
  await admin.connect();
  app = buildApi(config, "test");
  await app.ready();
});

async function clearTestState() {
  await admin.query(`BEGIN;
    ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
    TRUNCATE users, incident_types, audit_log, location_breadcrumbs RESTART IDENTITY CASCADE;
    ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
    COMMIT;`);
  await db.redis.flushdb();
}
beforeEach(async () => {
  await clearTestState();
  await seed(db.pool, config.DEMO_PASSWORD);
});
afterEach(clearTestState);
afterAll(async () => {
  await Promise.all([app?.close(), db.close(), admin?.end()]);
});

async function login(user: string) {
  const response = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: {
      email: `${user}@dispatch.example.test`,
      password: config.DEMO_PASSWORD,
    },
  });
  expect(response.statusCode).toBe(200);
  return authBody.parse(response.json());
}
const bearer = (accessToken: string) => ({
  authorization: `Bearer ${accessToken}`,
});
async function createIncident(assignmentStatus?: "offered" | "accepted") {
  const { rows } = await db.pool.query<{ id: string }>(`
    INSERT INTO incidents(requester_id,type_code,severity,note,location)
    SELECT id,'medical_general',2,'Synthetic incident',ST_MakePoint(3.4,6.45)::geography
    FROM users WHERE email='requester1@dispatch.example.test' RETURNING id`);
  const id = z.uuid().parse(rows[0]?.id);
  if (assignmentStatus) {
    await db.pool.query(
      `WITH offer AS (
      INSERT INTO assignments(incident_id,responder_id,status,attempt_no,expires_at)
      SELECT $1,r.id,$2,1,now()+interval '20 seconds' FROM responders r JOIN users u ON u.id=r.user_id
      WHERE u.email='responder1@dispatch.example.test' RETURNING id
    ) UPDATE incidents SET current_assignment_id=offer.id FROM offer WHERE incidents.id=$1`,
      [id, assignmentStatus],
    );
  }
  return id;
}

it("rotates each refresh token once under concurrence and revokes on logout", async () => {
  const { refreshToken } = await login("requester1");
  const refresh = () =>
    app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken },
    });
  const responses = await Promise.all([refresh(), refresh()]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  const next = authBody.parse(
    responses.find((r) => r.statusCode === 200)?.json(),
  );
  expect(next.refreshToken).not.toBe(refreshToken);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/auth/logout",
        payload: { refreshToken: next.refreshToken },
      })
    ).statusCode,
  ).toBe(204);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken: next.refreshToken },
      })
    ).statusCode,
  ).toBe(401);
});

it("keeps browser refresh tokens in an httpOnly cookie across reloads", async () => {
  const headers = {
    "x-edltp-session": "cookie",
    host: "dispatch.test",
    origin: "https://dispatch.test",
    "x-forwarded-proto": "https",
  };
  const loginResponse = await app.inject({
    method: "POST",
    url: "/auth/login",
    headers,
    payload: {
      email: "requester1@dispatch.example.test",
      password: config.DEMO_PASSWORD,
    },
  });
  expect(loginResponse.statusCode).toBe(200);
  expect(loginResponse.json()).not.toHaveProperty("refreshToken");
  const cookie = String(loginResponse.headers["set-cookie"]);
  expect(cookie).toContain("edltp_refresh=");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Lax");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("Path=/api/auth");
  const pair = cookie.split(";")[0]!;
  const refreshed = await app.inject({
    method: "POST",
    url: "/auth/refresh",
    headers: { ...headers, cookie: pair },
    payload: {},
  });
  expect(refreshed.statusCode).toBe(200);
  expect(refreshed.json()).not.toHaveProperty("refreshToken");
  const rotated = String(refreshed.headers["set-cookie"]).split(";")[0]!;
  expect(rotated).not.toBe(pair);
  // The pre-rotation cookie is single-use.
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { ...headers, cookie: pair },
        payload: {},
      })
    ).statusCode,
  ).toBe(401);
  // Cross-origin cookie use is rejected.
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { ...headers, cookie: rotated, origin: "https://evil.test" },
        payload: {},
      })
    ).statusCode,
  ).toBe(403);
  const logout = await app.inject({
    method: "POST",
    url: "/auth/logout",
    headers: { ...headers, cookie: rotated },
    payload: {},
  });
  expect(logout.statusCode).toBe(204);
  expect(String(logout.headers["set-cookie"])).toContain("Max-Age=0");
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { ...headers, cookie: rotated },
        payload: {},
      })
    ).statusCode,
  ).toBe(401);
});

it("rate limits repeated login attempts with Redis", async () => {
  await db.redis.set("auth:limit:127.0.0.1:/auth/login", "30", "EX", 60);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: "fake@example.test", password: "fake" },
      })
    ).statusCode,
  ).toBe(429);
});

it.each(["requester1", "responder1", "dispatcher1", "admin1"])(
  "%s can mint one-time Redis tickets",
  async (user) => {
    const { accessToken } = await login(user);
    const response = await app.inject({
      method: "POST",
      url: "/auth/ws-ticket",
      headers: bearer(accessToken),
    });
    expect(response.statusCode).toBe(200);
    const { ticket, expiresIn } = z
      .object({ ticket: z.string(), expiresIn: z.number() })
      .parse(response.json());
    expect(expiresIn).toBe(30);
    expect(await redeemTicket(db.redis, ticket)).toBeTruthy();
    expect(await redeemTicket(db.redis, ticket)).toBeNull();
  },
);

it.each([
  ["requester1", 200, true],
  ["requester2", 404, false],
  ["responder1", 200, false],
  ["responder2", 404, false],
  ["dispatcher1", 200, true],
  ["admin1", 200, true],
] as const)(
  "%s incident visibility is scoped and location is redacted until acceptance",
  async (user, status, precise) => {
    const id = await createIncident("offered");
    const { accessToken } = await login(user);
    const response = await app.inject({
      url: `/incidents/${id}`,
      headers: bearer(accessToken),
    });
    expect(response.statusCode).toBe(status);
    expect(
      Object.hasOwn(response.json<Record<string, unknown>>(), "location"),
    ).toBe(precise);
    const written = await db.pool.query(
      "SELECT * FROM audit_log WHERE entity_id=$1 AND action='incident.view'",
      [id],
    );
    expect(written.rowCount).toBe(status === 200 ? 1 : 0);
  },
);

it("shows the requester location to the accepting responder", async () => {
  const id = await createIncident("accepted");
  const { accessToken } = await login("responder1");
  const response = await app.inject({
    url: `/incidents/${id}`,
    headers: bearer(accessToken),
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ location: { lat: 6.45, lng: 3.4 } });
});

describe("audit RBAC and immutability", () => {
  it.each([
    ["requester1", 403],
    ["responder1", 403],
    ["dispatcher1", 200],
    ["admin1", 200],
  ] as const)("%s audit read yields %i", async (user, status) => {
    const { accessToken } = await login(user);
    expect(
      (await app.inject({ url: "/audit", headers: bearer(accessToken) }))
        .statusCode,
    ).toBe(status);
  });
  it("denies non-owner mutation and rejects administrative mutation at the database", async () => {
    await expect(db.pool.query("DELETE FROM audit_log")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.pool.query("UPDATE audit_log SET action=action"),
    ).rejects.toThrow(/permission denied/);
    await expect(admin.query("TRUNCATE audit_log")).rejects.toThrow(
      /append-only/,
    );
  });
});

it("seeds all accounts, units, and required emergency types idempotently", async () => {
  await seed(db.pool, config.DEMO_PASSWORD);
  const counts = await db.pool.query(
    "SELECT (SELECT count(*)::int FROM users) AS users,(SELECT count(*)::int FROM responders) AS units,(SELECT count(*)::int FROM incident_types) AS types",
  );
  expect(counts.rows[0]).toEqual({ users: 28, units: 20, types: 7 });
});
