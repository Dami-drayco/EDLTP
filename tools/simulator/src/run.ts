import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { hash } from "@node-rs/argon2";
import { WebSocket } from "ws";
import { z } from "zod";
import type { Pool } from "pg";
import type { Config } from "../../../packages/shared/src/config.js";
import { transaction } from "../../../packages/db/src/transaction.js";
import { eventSchema } from "../../../packages/shared/src/protocol.js";
import { SimApi } from "./http.js";
import { boundingBox, random, type Options } from "./options.js";
import { inspectRun } from "./report.js";

type Point = { lat: number; lng: number };
type Unit = { id: string; email: string; location: Point };
const types = [
  "medical_cardiac",
  "medical_general",
  "accident_injury",
  "fire_structure",
  "fire_small",
  "crime_in_progress",
  "crime_report",
];
const kinds = [
  "ambulance",
  "ambulance",
  "ambulance",
  "fire",
  "police",
] as const;
const settingsFor = {
  ambulance: ["oxygen", "als"],
  fire: ["ladder", "rescue"],
  police: ["patrol"],
};
const mission = z.object({ assignmentId: z.uuid(), incidentId: z.uuid() });
const snap = z.object({
  location: z.object({ lat: z.number(), lng: z.number() }).optional(),
});
const terminal = new Set(["resolved", "cancelled", "unmatched"]);

async function batch<T>(
  rows: T[],
  limit: number,
  run: (row: T, index: number) => Promise<void>,
) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, rows.length) }, async () => {
      while (cursor < rows.length) {
        const index = cursor++;
        const row = rows[index];
        if (row !== undefined) await run(row, index);
      }
    }),
  );
}
function between(from: Point, to: Point, progress: number) {
  // A shallow bend avoids perfectly straight synthetic tracks.
  const bend = Math.sin(progress * Math.PI) * 0.08;
  return {
    lat: from.lat + (to.lat - from.lat) * progress + (to.lng - from.lng) * bend,
    lng: from.lng + (to.lng - from.lng) * progress - (to.lat - from.lat) * bend,
  };
}
async function provision(pool: Pool, options: Options, password: string) {
  const key = randomUUID().slice(0, 8);
  const encoded = await hash(password);
  const prng = random(options.seed);
  const bounds = boundingBox(options);
  const location = () => ({
    lat: bounds.south + prng() * (bounds.north - bounds.south),
    lng: bounds.west + prng() * (bounds.east - bounds.west),
  });
  return transaction(pool, async (client) => {
    const units: Unit[] = [];
    for (let index = 0; index < options.responders; index++) {
      const email = `u${index}.${key}@simulation.dispatch.example.test`;
      const role = kinds[index % kinds.length] ?? "ambulance";
      const point = location();
      const { rows } = await client.query<{ id: string }>(
        `WITH account AS (
        INSERT INTO users(email,password_hash,role,display_name)
        VALUES($1,$2,'responder',$3) RETURNING id
      )
      INSERT INTO responders(user_id,unit_code,kind,capabilities,location)
      SELECT id,$3,$4,$5,ST_MakePoint($6,$7)::geography FROM account RETURNING id`,
        [
          email,
          encoded,
          `SIM-${key}-${index}`,
          role,
          index % 4 === 0 ? settingsFor[role].slice(0, 1) : settingsFor[role],
          point.lng,
          point.lat,
        ],
      );
      units.push({ id: z.uuid().parse(rows[0]?.id), email, location: point });
    }
    const requesters = Array.from(
      { length: 5 },
      (_, i) => `r${i}.${key}@simulation.dispatch.example.test`,
    );
    for (const email of requesters)
      await client.query(
        "INSERT INTO users(email,password_hash,role,display_name) VALUES($1,$2,'requester','Simulation requester')",
        [email, encoded],
      );
    return { units, requesters, location };
  });
}

interface Mission {
  id: string;
  incidentId: string;
  start: Point;
  target: Point;
  began: number;
  duration: number;
}
class VirtualUnit {
  private readonly api: SimApi;
  private readonly prng: () => number;
  private readonly handled = new Set<string>();
  private socket?: WebSocket;
  private sequence = Date.now();
  private resume = 0;
  private stopped = false;
  private finishing = false;
  private paused = false;
  private timer?: ReturnType<typeof setInterval>;
  private job?: Mission;
  private point: Point;
  readonly tasks = new Set<Promise<void>>();
  constructor(
    private readonly unit: Unit,
    index: number,
    http: string,
    private readonly ws: string,
    private readonly config: Config,
    private readonly options: Options,
    private readonly shouldDrop: (incidentId: string) => boolean,
    private readonly errors: string[],
  ) {
    this.api = new SimApi(http, config.JWT_SECRET);
    this.prng = random(options.seed + index * 14971 + 43);
    this.point = unit.location;
  }

  private emit(data: object) {
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify(data));
  }
  async connect() {
    const ticket = await this.api.ticket();
    const socket = new WebSocket(this.ws);
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const limit = setTimeout(
        () =>
          reject(new Error("Virtual responder socket did not authenticate")),
        8000,
      );
      socket.on("error", (err) => {
        clearTimeout(limit);
        reject(err);
      });
      socket.once("close", () => {
        clearTimeout(limit);
        reject(new Error("Virtual socket closed during auth"));
      });
      socket.once("open", () => this.emit({ type: "auth", ticket }));
      socket.on("message", (raw) => {
        let payload: unknown;
        try {
          payload = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (
          z.object({ type: z.literal("authenticated") }).safeParse(payload)
            .success
        ) {
          const channel = `responder:${this.unit.id}`;
          this.emit({
            type: "subscribe",
            channels: [channel],
            resume: { [channel]: this.resume },
          });
          clearTimeout(limit);
          resolve();
          return;
        }
        const envelope = eventSchema.safeParse(payload);
        if (!envelope.success || envelope.data.seq <= this.resume) return;
        const message = envelope.data;
        this.resume = message.seq;
        this.emit({ type: "ack", ch: message.ch, seq: message.seq });
        const parsed = mission.safeParse(message.data);
        if (!parsed.success) return;
        const item = parsed.data;
        if (
          message.type === "assignment.offered" &&
          !this.handled.has(item.assignmentId)
        ) {
          this.handled.add(item.assignmentId);
          this.run(() => this.offer(item));
        } else if (
          this.job?.id === item.assignmentId &&
          ["assignment.cancelled", "assignment.failed_offline"].includes(
            message.type,
          )
        ) {
          this.job = undefined;
        }
      });
    });
  }

  async start() {
    await this.api.login(this.unit.email, this.config.DEMO_PASSWORD);
    await this.connect();
    await this.api.call(z.unknown(), "/responders/me/availability", "PUT", {
      available: true,
    });
    this.telemetry();
    this.timer = setInterval(() => {
      this.telemetry();
    }, 3000);
  }

  private run(action: () => Promise<void>) {
    const task = action()
      .catch((error: unknown) => {
        if (!this.stopped) this.errors.push(String(error));
      })
      .finally(() => this.tasks.delete(task));
    this.tasks.add(task);
  }
  private async offer(item: z.infer<typeof mission>) {
    const draw = this.prng();
    const delay = 1000 + Math.floor(this.prng() * 7000);
    if (draw >= 0.95) return;
    await wait(delay);
    if (this.stopped || this.paused) return;
    const action = draw < 0.85 ? "accept" : "decline";
    await this.api.call(
      z.unknown(),
      `/offers/${item.assignmentId}/${action}`,
      "POST",
      action === "decline" ? { reason: "Seeded simulator decline" } : {},
      item.assignmentId,
    );
    if (action === "decline") return;
    const incident = await this.api.call(snap, `/incidents/${item.incidentId}`);
    if (!incident.location)
      throw new Error("Accepted incident location missing");
    await this.api.call(
      z.unknown(),
      `/assignments/${item.assignmentId}/status`,
      "POST",
      { status: "en_route" },
    );
    if (this.options.chaos && this.shouldDrop(item.incidentId)) {
      this.paused = true;
      this.socket?.terminate();
      return;
    }
    const distance = Math.hypot(
      (this.point.lat - incident.location.lat) * 111000,
      (this.point.lng - incident.location.lng) *
        111000 *
        Math.cos((this.point.lat * Math.PI) / 180),
    );
    this.job = {
      id: item.assignmentId,
      incidentId: item.incidentId,
      start: this.point,
      target: incident.location,
      began: Date.now(),
      duration: Math.max(
        3000,
        Math.min(15000, (distance / 60) * 1000) / this.options.speed,
      ),
    };
  }

  private telemetry() {
    if (this.stopped || this.paused) return;
    const job = this.job;
    if (job) {
      const progress = Math.min(1, (Date.now() - job.began) / job.duration);
      this.point = between(job.start, job.target, progress);
      if (progress === 1 && !this.finishing) {
        this.finishing = true;
        this.run(async () => {
          try {
            await this.api.call(
              z.unknown(),
              `/assignments/${job.id}/status`,
              "POST",
              { status: "on_scene" },
            );
            await this.api.call(
              z.unknown(),
              `/assignments/${job.id}/status`,
              "POST",
              { status: "completed" },
            );
          } finally {
            this.finishing = false;
            if (this.job?.id === job.id) this.job = undefined;
          }
        });
      }
    }
    this.sequence = Math.max(Date.now(), this.sequence + 1);
    const frame = {
      type: "loc",
      ...this.point,
      heading: 0,
      speed: job ? 12 : 0,
      accuracy: 4,
      locSeq: this.sequence,
    };
    this.emit(frame);
    if (this.options.chaos && this.prng() < 0.08)
      this.emit({
        ...frame,
        locSeq: this.sequence - 1,
        lat: this.point.lat + 0.02,
      });
  }

  disrupt() {
    if (this.stopped || this.paused || this.job) return;
    this.paused = true;
    this.socket?.terminate();
    this.run(async () => {
      await wait(500);
      if (!this.stopped) {
        await this.connect();
        this.paused = false;
      }
    });
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.socket?.terminate();
    await Promise.allSettled(this.tasks);
    await this.api
      .call(z.unknown(), "/responders/me/availability", "PUT", {
        available: false,
      })
      .catch(() => {});
  }
}

async function gatewaySamples(ws: string) {
  const url = new URL("/metrics", ws);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  const result = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!result.ok)
    throw new Error(`Gateway telemetry metrics returned ${result.status}`);
  const body = await result.text();
  return Number(
    /^edltp_locations_ingested_total (\d+)$/m.exec(body)?.[1] ?? NaN,
  );
}

export async function runSimulation(
  config: Config,
  pool: Pool,
  options: Options,
  endpoints: { http: string; ws: string },
) {
  const { units, requesters, location } = await provision(
    pool,
    options,
    config.DEMO_PASSWORD,
  );
  const incidents: string[] = [];
  const begin = performance.now();
  const offline = new Map<string, number>();
  const errors: string[] = [];
  const chaosTimer: ReturnType<typeof setTimeout>[] = [];
  const accounts = units.map(
    (unit, i) =>
      new VirtualUnit(
        unit,
        i,
        endpoints.http,
        endpoints.ws,
        config,
        options,
        (incident) => {
          if (offline.size || options.incidents < 2) return false;
          offline.set(incident, Date.now());
          return true;
        },
        errors,
      ),
  );
  try {
    await batch(accounts, 16, (unit) => unit.start());
    if (options.chaos) {
      for (const i of [3, 11, 17]) {
        const selected = accounts[i];
        if (selected)
          chaosTimer.push(setTimeout(() => selected.disrupt(), 1000 + i * 100));
      }
    }
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const ready = await pool.query<{ count: number }>(
        `
        SELECT count(*)::int AS count FROM responders WHERE id=ANY($1::uuid[])
          AND status='available' AND conn_state='connected' AND location_updated_at IS NOT NULL`,
        [units.map((unit) => unit.id)],
      );
      if (ready.rows[0]?.count === units.length) break;
      await wait(50);
    }
    const functioning = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM responders WHERE id=ANY($1::uuid[]) AND status='available' AND conn_state='connected' AND location_updated_at IS NOT NULL",
      [units.map((unit) => unit.id)],
    );
    if (functioning.rows[0]?.count !== units.length)
      throw new Error("Not all synthetic responders became matchable");
    const locationsBefore = await gatewaySamples(endpoints.ws);
    const sampleStarted = performance.now();
    const actors = await Promise.all(
      requesters.map(async (email) => {
        const api = new SimApi(endpoints.http, config.JWT_SECRET);
        await api.login(email, config.DEMO_PASSWORD);
        return api;
      }),
    );
    const prng = random(options.seed + 71);
    let arrival = 0;
    const requests = Array.from({ length: options.incidents }, (_, index) => {
      if (!options.burst)
        arrival += Math.floor(
          (-Math.log(Math.max(0.0001, 1 - prng())) * 360) / options.speed,
        );
      const type =
        types[Math.floor(prng() * types.length)] ?? "medical_general";
      return { index, at: arrival, body: { ...location(), typeCode: type } };
    });
    await Promise.all(
      requests.map(async (record) => {
        if (record.at) await wait(record.at);
        const api = actors[record.index % actors.length];
        if (!api) throw new Error("No synthetic requester");
        const key = randomUUID();
        const call = () =>
          api.call(
            z.object({ id: z.uuid() }),
            "/incidents",
            "POST",
            record.body,
            key,
          );
        const answer = await call();
        incidents.push(answer.id);
        if (
          options.chaos &&
          record.index % 8 === 0 &&
          (await call()).id !== answer.id
        )
          errors.push("Duplicate request created another incident");
      }),
    );
    // Several consecutive 20-second nonresponses and a later trip can
    // legitimately outlast one offer window. Keep measuring each incident
    // until terminal or until the overall retry budget is exhausted.
    const end = Date.now() + (options.chaos ? 210000 : 150000);
    while (Date.now() < end) {
      const { rows } = await pool.query<{ status: string }>(
        "SELECT status FROM incidents WHERE id=ANY($1::uuid[])",
        [incidents],
      );
      if (
        rows.length === options.incidents &&
        rows.every((row) => terminal.has(row.status))
      )
        break;
      await wait(200);
    }
    const result = await inspectRun(pool, incidents, offline);
    const sampleSeconds = (performance.now() - sampleStarted) / 1000;
    const ingested = (await gatewaySamples(endpoints.ws)) - locationsBefore;
    return {
      seed: options.seed,
      locationSamples: ingested,
      locationsPerSecond: ingested / sampleSeconds,
      chaos: options.chaos,
      responders: units.length,
      durationMs: Math.round(performance.now() - begin),
      ...result,
      violations: [
        ...result.violations,
        ...errors,
        ...(options.chaos && options.incidents >= 2 && offline.size === 0
          ? ["No planned offline failure was injected"]
          : []),
      ],
    };
  } finally {
    for (const timer of chaosTimer) clearTimeout(timer);
    await batch(accounts, 24, async (unit) => {
      await unit.stop();
    });
  }
}
