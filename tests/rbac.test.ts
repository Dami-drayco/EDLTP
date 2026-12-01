import { WebSocket } from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import type { InjectOptions } from "fastify";
import { buildApi } from "../apps/api/src/app.js";
import { buildGateway } from "../apps/gateway/src/app.js";
import { issueTicket, signAccess } from "../apps/api/src/auth/tokens.js";
import { connect } from "../packages/db/src/connections.js";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { seed } from "../packages/db/src/seed.js";
import { loadConfig } from "../packages/shared/src/config.js";
import {
  actorSchema,
  type Actor,
  type Role,
} from "../packages/shared/src/auth.js";

const config = loadConfig();
const db = connect(config, "test");
const admin = administrator(config, "dispatch_test");
const api = buildApi(config, "test");
const gateway = buildGateway(config, "test");
const roles = ["requester", "responder", "dispatcher", "admin"] as const;
const accounts = new Map<Role, Actor>();
let address: string;
let requesterId: string;
let incidentId: string;
let assignmentId: string;
let unitId: string;
let spareId: string;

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
  accounts.clear();
  for (const role of roles) {
    const { rows } = await db.pool.query(
      'SELECT id,role,display_name AS "displayName" FROM users WHERE email=$1',
      [`${role}1@dispatch.example.test`],
    );
    accounts.set(role, actorSchema.parse(rows[0]));
  }
  requesterId = actorSchema.parse(accounts.get("requester")).id;
  const responder = actorSchema.parse(accounts.get("responder")).id;
  unitId = z
    .uuid()
    .parse(
      (
        await db.pool.query("SELECT id FROM responders WHERE user_id=$1", [
          responder,
        ])
      ).rows[0]?.id,
    );
  spareId = z
    .uuid()
    .parse(
      (
        await db.pool.query(
          "SELECT id FROM responders WHERE unit_code='AMBULANCE-4'",
        )
      ).rows[0]?.id,
    );
  incidentId = z.uuid().parse(
    (
      await db.pool.query(
        `INSERT INTO incidents(requester_id,type_code,severity,status,location)
    VALUES($1,'medical_general',1,'offered',ST_MakePoint(3.4,6.45)::geography) RETURNING id`,
        [requesterId],
      )
    ).rows[0]?.id,
  );
  assignmentId = z.uuid().parse(
    (
      await db.pool.query(
        `
    INSERT INTO assignments(incident_id,responder_id,status,attempt_no,expires_at)
    VALUES($1,$2,'offered',1,clock_timestamp()+interval '20 seconds') RETURNING id`,
        [incidentId, unitId],
      )
    ).rows[0]?.id,
  );
  await db.pool.query(
    "UPDATE incidents SET current_assignment_id=$2 WHERE id=$1",
    [incidentId, assignmentId],
  );
  await db.pool.query(
    `UPDATE responders SET status=CASE WHEN id=$1 THEN 'reserved'::responder_status ELSE 'available'::responder_status END,
    conn_state='connected',last_seen_at=clock_timestamp() WHERE id IN ($1,$2)`,
    [unitId, spareId],
  );
});
afterEach(clear);
afterAll(async () => {
  await Promise.all([gateway.close(), api.close()]);
  await Promise.all([admin.end(), db.close()]);
});

async function request(role: Role, options: InjectOptions) {
  const token = await signAccess(
    actorSchema.parse(accounts.get(role)),
    config.JWT_SECRET,
  );
  return api.inject({
    ...options,
    headers: {
      ...options.headers,
      authorization: `Bearer ${token}`,
      "idempotency-key": crypto.randomUUID(),
    },
  });
}
async function markAccepted() {
  await db.pool.query("UPDATE assignments SET status='accepted' WHERE id=$1", [
    assignmentId,
  ]);
  await db.pool.query("UPDATE incidents SET status='assigned' WHERE id=$1", [
    incidentId,
  ]);
  await db.pool.query("UPDATE responders SET status='busy' WHERE id=$1", [
    unitId,
  ]);
}
function body(response: { json(): unknown }) {
  return z.record(z.string(), z.unknown()).parse(response.json());
}
const staff = (role: Role) => role === "dispatcher" || role === "admin";
async function dispatchSocket(role: Role) {
  const actor = actorSchema.parse(accounts.get(role));
  const { ticket } = await issueTicket(db.redis, {
    actor,
    expiresAt: Math.floor(Date.now() / 1000) + 120,
  });
  const socket = new WebSocket(address);
  try {
    return await new Promise<string>((resolve, reject) => {
      socket.on("error", reject);
      socket.once("open", () =>
        socket.send(JSON.stringify({ type: "auth", ticket })),
      );
      socket.on("message", (raw) => {
        const response = z
          .object({ type: z.string() })
          .parse(JSON.parse(raw.toString()));
        if (response.type === "authenticated")
          socket.send(
            JSON.stringify({
              type: "subscribe",
              channels: ["dispatch:all"],
              resume: {},
            }),
          );
        else resolve(response.type);
      });
    });
  } finally {
    socket.terminate();
  }
}

const cases: { label: string; run: (role: Role) => Promise<void> }[] = [
  {
    label: "create incident",
    run: async (role) => {
      const res = await request(role, {
        method: "POST",
        url: "/incidents",
        payload: {
          requesterId,
          typeCode: "medical_general",
          lat: 6.45,
          lng: 3.4,
        },
      });
      expect(res.statusCode).toBe(role === "responder" ? 403 : 201);
    },
  },
  {
    label: "view incident",
    run: async (role) => {
      const allowed = await request(role, { url: `/incidents/${incidentId}` });
      expect(allowed.statusCode).toBe(200);
      const other = await db.pool.query<{
        id: string;
      }>(`INSERT INTO incidents(requester_id,type_code,severity,location)
      SELECT id,'medical_general',1,ST_MakePoint(3.4,6.45)::geography FROM users
      WHERE email='requester2@dispatch.example.test' RETURNING id`);
      const denied = await request(role, {
        url: `/incidents/${other.rows[0]?.id}`,
      });
      expect(denied.statusCode).toBe(staff(role) ? 200 : 404);
    },
  },
  {
    label: "see responder live location",
    run: async (role) => {
      if (role === "requester") {
        expect(
          body(await request(role, { url: `/incidents/${incidentId}` }))
            .tracking,
        ).toBeUndefined();
        await markAccepted();
        expect(
          body(await request(role, { url: `/incidents/${incidentId}` }))
            .tracking,
        ).toMatchObject({ id: unitId });
      } else if (role === "responder") {
        const own = await request(role, { url: "/snapshots/responder" });
        expect(body(own).responder).toMatchObject({ id: unitId });
        expect((await request(role, { url: "/responders" })).statusCode).toBe(
          403,
        );
      } else
        expect((await request(role, { url: "/responders" })).statusCode).toBe(
          200,
        );
    },
  },
  {
    label: "see requester precise location",
    run: async (role) => {
      const before = body(
        await request(role, { url: `/incidents/${incidentId}` }),
      );
      if (role === "responder") expect(before.location).toBeUndefined();
      else expect(before.location).toMatchObject({ lat: 6.45, lng: 3.4 });
      await markAccepted();
      expect(
        body(await request(role, { url: `/incidents/${incidentId}` })).location,
      ).toMatchObject({ lat: 6.45, lng: 3.4 });
    },
  },
  {
    label: "accept or decline offer",
    run: async (role) => {
      const res = await request(role, {
        method: "POST",
        url: `/offers/${assignmentId}/accept`,
        payload: {},
      });
      expect(res.statusCode).toBe(role === "responder" ? 200 : 403);
      if (role === "responder") {
        const other = z.uuid().parse(
          (
            await db.pool.query(
              `INSERT INTO assignments(incident_id,responder_id,status,attempt_no,expires_at)
        VALUES($1,$2,'cancelled',2,clock_timestamp()+interval '20 seconds') RETURNING id`,
              [incidentId, spareId],
            )
          ).rows[0]?.id,
        );
        expect(
          (
            await request(role, {
              method: "POST",
              url: `/offers/${other}/decline`,
              payload: {},
            })
          ).statusCode,
        ).toBe(404);
      }
    },
  },
  {
    label: "change assignment status",
    run: async (role) => {
      await markAccepted();
      const url = `/assignments/${assignmentId}/status`;
      if (role === "dispatcher")
        expect(
          (
            await request(role, {
              method: "POST",
              url,
              payload: { status: "en_route" },
            })
          ).statusCode,
        ).toBe(422);
      const res = await request(role, {
        method: "POST",
        url,
        payload: { status: "en_route", reason: "Matrix verification" },
      });
      expect(res.statusCode).toBe(role === "requester" ? 403 : 200);
      if (staff(role)) {
        const move = (status: string) =>
          request(role, {
            method: "POST",
            url,
            payload: { status, reason: "Matrix verification" },
          });
        expect((await move("completed")).statusCode).toBe(409);
        expect((await move("on_scene")).statusCode).toBe(200);
        expect((await move("completed")).statusCode).toBe(200);
        const event = await db.pool.query(
          "SELECT actor_id,after->>'reason' AS reason FROM audit_log WHERE action='assignment.completed' AND entity_id=$1",
          [incidentId],
        );
        expect(event.rows[0]).toEqual({
          actor_id: accounts.get(role)?.id,
          reason: "Matrix verification",
        });
      }
    },
  },
  {
    label: "force assign or reassign",
    run: async (role) => {
      const reassign = await request(role, {
        method: "POST",
        url: `/incidents/${incidentId}/reassign`,
        payload: { reason: "Matrix verification" },
      });
      expect(reassign.statusCode).toBe(staff(role) ? 200 : 403);
      const force = await request(role, {
        method: "POST",
        url: `/incidents/${incidentId}/force-assign`,
        payload: {
          reason: "Matrix verification",
          responderId: spareId,
          version: 0,
        },
      });
      expect(force.statusCode).toBe(staff(role) ? 200 : 403);
    },
  },
  {
    label: "cancel incident",
    run: async (role) => {
      const res = await request(role, {
        method: "POST",
        url: `/incidents/${incidentId}/cancel`,
        payload: { reason: "Matrix verification" },
      });
      expect(res.statusCode).toBe(role === "responder" ? 403 : 200);
      if (role === "requester") {
        const unit = await db.pool.query(
          "SELECT status FROM responders WHERE id=$1",
          [unitId],
        );
        expect(unit.rows[0]).toEqual({ status: "available" });
        const notice = await db.pool.query(
          "SELECT payload FROM incident_events WHERE incident_id=$1 AND type='assignment.cancelled'",
          [incidentId],
        );
        expect(notice.rows[0]?.payload).toMatchObject({ responderId: unitId });
      }
    },
  },
  {
    label: "read audit log",
    run: async (role) => {
      expect((await request(role, { url: "/audit" })).statusCode).toBe(
        staff(role) ? 200 : 403,
      );
    },
  },
  {
    label: "manage users and units",
    run: async (role) => {
      const expected = role === "admin" ? 200 : 403;
      const profile = await request(role, {
        method: "PATCH",
        url: `/admin/users/${requesterId}`,
        payload: { displayName: "Synthetic requester" },
      });
      expect(profile.statusCode).toBe(expected);
      const unit = await request(role, {
        method: "PATCH",
        url: `/admin/responders/${spareId}`,
        payload: { kind: "ambulance", capabilities: ["oxygen"], version: 0 },
      });
      expect(unit.statusCode).toBe(expected);
    },
  },
  {
    label: "subscribe to dispatch:all",
    run: async (role) =>
      expect(await dispatchSocket(role)).toBe(
        staff(role) ? "resume_complete" : "error",
      ),
  },
];
it.each(
  cases.flatMap((entry) =>
    roles.map((role) => ({ permission: entry.label, role, check: entry.run })),
  ),
)(
  "RBAC matrix: $role can or cannot $permission as specified",
  async ({ role, check }) => check(role),
);
it("serves Prometheus metrics to loopback only", async () => {
  const res = await api.inject({ url: "/metrics", remoteAddress: "127.0.0.1" });
  expect(res.statusCode).toBe(200);
  expect(res.body).toContain('edltp_match_decision_seconds_bucket{le="2"}');
  expect(res.body).toContain("edltp_offers_total 1");
  expect(
    (await api.inject({ url: "/metrics", remoteAddress: "192.0.2.9" }))
      .statusCode,
  ).toBe(404);
});

it.each([
  ["medical_cardiac", "ambulance", ["oxygen"]],
  ["medical_general", "ambulance", []],
  ["accident_injury", "ambulance", []],
  ["fire_structure", "fire", ["ladder"]],
  ["fire_small", "fire", []],
  ["crime_in_progress", "police", []],
  ["crime_report", "police", []],
] as const)(
  "maps the configured %s emergency to its kind and mandatory capabilities",
  async (code, kind, required) => {
    const result = await db.pool.query(
      "SELECT responder_kind,required_capabilities,default_severity FROM incident_types WHERE code=$1",
      [code],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      responder_kind: kind,
      required_capabilities: required,
    });
    expect([1, 2, 3]).toContain(result.rows[0]?.default_severity);
  },
);
