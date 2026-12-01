import { registerMetrics } from "../../../packages/db/src/metrics.js";
import { WebSocket, WebSocketServer } from "ws";
import { Redis } from "ioredis";
import { createService } from "../../../packages/shared/src/service.js";
import type { Config } from "../../../packages/shared/src/config.js";
import { connect } from "../../../packages/db/src/connections.js";
import { presenceStore } from "../../../packages/db/src/presence.js";
import { channelCursor, readReplay } from "../../../packages/db/src/outbox.js";
import { transaction } from "../../../packages/db/src/transaction.js";
import {
  gatewayFrame,
  type LocationFrame,
} from "../../../packages/shared/src/location.js";
import {
  relayTopic,
  replayLimit,
  wireEvent,
  type WireEvent,
} from "../../../packages/shared/src/protocol.js";
import { redeemTicket } from "../../api/src/auth/tokens.js";
import { audience, canSubscribe } from "./channels.js";

interface Feed {
  dispatch(event: WireEvent): void;
  recover(): void;
}

export function buildGateway(config: Config, mode: "development" | "test") {
  const db = connect(config, mode);
  const app = createService("gateway", config, mode, db);
  const server = new WebSocketServer({ noServer: true, maxPayload: 8192 });
  const store = presenceStore(
    db.pool,
    db.redis,
    config.HEARTBEAT_DEGRADED_SECONDS,
  );
  const redisUrl = mode === "test" ? config.TEST_REDIS_URL : config.REDIS_URL;
  const subscriber = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    connectTimeout: 2000,
  });
  const feeds = new Set<Feed>();
  let locations = 0;
  registerMetrics(app, db.pool, () => ({
    connections: server.clients.size,
    locations,
  }));
  subscriber.on("error", (err) =>
    app.log.warn({ err }, "Live event subscriber error"),
  );
  subscriber.on("ready", () => {
    for (const feed of feeds) feed.recover();
  });
  subscriber.on("message", (_topic, raw) => {
    try {
      const message = wireEvent.parse(JSON.parse(raw));
      for (const feed of feeds) feed.dispatch(message);
    } catch (err) {
      app.log.warn({ err }, "Live event rejected");
    }
  });
  app.addHook("onReady", async () => {
    await subscriber.subscribe(relayTopic(db.redis.options.db));
  });
  app.server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws") return socket.destroy();
    server.handleUpgrade(request, socket, head, (ws) =>
      server.emit("connection", ws, request),
    );
  });

  async function publishLocation(unitId: string, frame: LocationFrame) {
    const incident = await transaction(db.pool, async (client) => {
      const {
        rows: [active],
      } = await client.query<{ incident_id: string }>(
        `
        SELECT a.incident_id FROM assignments a JOIN incidents i ON i.current_assignment_id=a.id
        WHERE a.responder_id=$1 AND a.status IN ('accepted','en_route','on_scene')`,
        [unitId],
      );
      if (!active) return null;
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,842604))",
        [unitId],
      );
      await client.query(
        `INSERT INTO location_breadcrumbs(responder_id,incident_id,geom,recorded_at)
        SELECT $1,$2,ST_MakePoint($3,$4)::geography,clock_timestamp()
        WHERE NOT EXISTS (SELECT 1 FROM location_breadcrumbs WHERE incident_id=$2 AND responder_id=$1
          AND recorded_at>clock_timestamp()-interval '10 seconds')`,
        [unitId, active.incident_id, frame.lng, frame.lat],
      );
      return active.incident_id;
    });
    const { lat, lng, heading, speed, accuracy, locSeq } = frame;
    const event = {
      v: 1,
      type: "location",
      ts: new Date().toISOString(),
      locSeq,
      data: { responderId: unitId, lat, lng, heading, speed, accuracy },
    };
    const channels = incident
      ? ["dispatch:all", `responder:${unitId}`, `incident:${incident}`]
      : ["dispatch:all", `responder:${unitId}`];
    for (const ch of channels)
      await db.redis.publish(
        relayTopic(db.redis.options.db),
        JSON.stringify({ ...event, ch }),
      );
  }

  server.on("connection", (socket) => {
    let session: Awaited<ReturnType<typeof redeemTicket>>;
    let unitId: string | undefined;
    let inbox = Promise.resolve();
    const subscriptions = new Map<string, number>();
    const deadline = setTimeout(
      () => socket.close(4401, "Authentication required"),
      5000,
    );
    let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
    let leaseTimer: ReturnType<typeof setTimeout> | undefined;
    let queued = 0;
    const alive = () => {
      clearTimeout(heartbeatTimer);
      if (socket.readyState === WebSocket.OPEN)
        heartbeatTimer = setTimeout(
          () => socket.close(4408, "Heartbeat timed out"),
          config.HEARTBEAT_DEGRADED_SECONDS * 1000,
        );
    };
    const send = (message: object) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 256 * 1024) {
        socket.close(4409, "Resync after backpressure");
        return;
      }
      socket.send(JSON.stringify(message));
    };
    const work = (run: () => Promise<void>) => {
      if (queued >= 1024) {
        socket.close(4409, "Resync after backpressure");
        return;
      }
      queued++;
      inbox = inbox
        .then(async () => {
          if (socket.readyState === WebSocket.OPEN) await run();
        })
        .catch((err: unknown) => {
          app.log.warn({ err }, "WebSocket operation rejected");
          send({ type: "error", code: "INVALID_FRAME" });
        })
        .finally(() => {
          queued--;
        });
    };
    const authorized = async (ch: string) =>
      session && canSubscribe(db.pool, session.actor, ch, unitId);
    async function catchUp(ch: string, after: number, announce: boolean) {
      if (!(await authorized(ch))) {
        subscriptions.delete(ch);
        send({ type: "error", code: "FORBIDDEN", ch });
        return;
      }
      const events = await readReplay(db.pool, ch, after, replayLimit + 1);
      const current = events.at(-1)?.seq ?? (await channelCursor(db.pool, ch));
      const gap = events.some((item, index) => item.seq !== after + index + 1);
      if (
        events.length > replayLimit ||
        gap ||
        (!events.length && after !== current)
      ) {
        subscriptions.delete(ch);
        send({ type: "resync_required", ch, asOfSeq: current });
        return;
      }
      for (const item of events)
        if (session) send(audience(item, session.actor));
      subscriptions.set(ch, current);
      if (announce) send({ type: "resume_complete", ch, asOfSeq: current });
    }
    const feed: Feed = {
      dispatch(event) {
        if (!subscriptions.has(event.ch)) return;
        work(async () => {
          const current = subscriptions.get(event.ch);
          if (current === undefined || !session) return;
          if ("seq" in event && event.seq <= current) return;
          if (!(await authorized(event.ch))) {
            subscriptions.delete(event.ch);
            send({ type: "error", code: "FORBIDDEN", ch: event.ch });
            return;
          }
          if ("seq" in event) {
            if (event.seq > current + 1) {
              await catchUp(event.ch, current, true);
              return;
            }
            subscriptions.set(event.ch, event.seq);
          }
          if (
            event.type === "location" &&
            "locSeq" in event &&
            event.ch.startsWith("incident:")
          ) {
            const currentAssignment = await db.pool.query(
              `
              SELECT 1 FROM incidents i JOIN assignments a ON a.id=i.current_assignment_id
              WHERE i.id=$1 AND a.responder_id=$2 AND a.status IN ('accepted','en_route','on_scene')`,
              [event.ch.slice(9), event.data.responderId],
            );
            if (!currentAssignment.rowCount) return;
          }
          send(audience(event, session.actor));
        });
      },
      recover() {
        work(async () => {
          for (const [ch, cursor] of subscriptions)
            await catchUp(ch, cursor, false);
        });
      },
    };
    feeds.add(feed);
    socket.on("error", (error) =>
      app.log.warn({ err: error }, "WebSocket error"),
    );
    socket.on("close", () => {
      feeds.delete(feed);
      clearTimeout(deadline);
      clearTimeout(heartbeatTimer);
      clearTimeout(leaseTimer);
    });
    socket.on("message", (raw) =>
      work(async () => {
        const frame = gatewayFrame.parse(JSON.parse(raw.toString()));
        if (!session) {
          if (frame.type !== "auth")
            return socket.close(4401, "Authentication required");
          session = await redeemTicket(db.redis, frame.ticket);
          if (!session) return socket.close(4401, "Invalid ticket");
          clearTimeout(deadline);
          if (session.actor.role === "responder") {
            const { rows } = await db.pool.query<{ id: string }>(
              "SELECT id FROM responders WHERE user_id=$1",
              [session.actor.id],
            );
            unitId = rows[0]?.id;
            if (unitId) await store.heartbeat(unitId);
          }
          alive();
          if (socket.readyState !== WebSocket.OPEN) {
            clearTimeout(heartbeatTimer);
            return;
          }
          leaseTimer = setTimeout(
            () => socket.close(4401, "Access token expired"),
            Math.max(0, session.expiresAt * 1000 - Date.now()),
          );
          send({ type: "authenticated" });
          return;
        }
        if (frame.type === "ping") {
          if (unitId) await store.heartbeat(unitId);
          alive();
          send({ type: "pong" });
          for (const [ch, cursor] of subscriptions)
            await catchUp(ch, cursor, false);
        } else if (frame.type === "subscribe") {
          for (const ch of frame.channels) {
            if (!subscriptions.has(ch) && subscriptions.size >= 20) {
              send({ type: "error", code: "SUBSCRIPTION_LIMIT" });
              break;
            }
            // Register before reading. Pub/sub callbacks queue behind replay;
            // any duplicates are dropped against the cursor after catch-up.
            subscriptions.set(ch, frame.resume[ch] ?? 0);
            await catchUp(ch, frame.resume[ch] ?? 0, true);
          }
        } else if (frame.type === "ack") {
          if (frame.seq > (subscriptions.get(frame.ch) ?? -1))
            send({ type: "error", code: "INVALID_ACK", ch: frame.ch });
        } else if (frame.type === "loc" && unitId) {
          if (await store.location(unitId, frame))
            await publishLocation(unitId, frame);
          locations++;
          alive();
        } else {
          send({ type: "error", code: "FORBIDDEN" });
        }
      }),
    );
  });
  app.addHook("preClose", async () => {
    subscriber.disconnect();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  return app;
}
