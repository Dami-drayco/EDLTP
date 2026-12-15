import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { LogController } from "fastify";
import { createServer as createViteServer } from "vite";
import { WebSocket, WebSocketServer } from "ws";
import { audience } from "./apps/gateway/src/channels.js";
import { MemoryEngine } from "./packages/db/src/memory-engine.js";
import type { Actor } from "./packages/shared/src/auth.js";
import { loadConfig } from "./packages/shared/src/config.js";
import { gatewayFrame } from "./packages/shared/src/location.js";
import {
  replayLimit,
  type WireEvent,
} from "./packages/shared/src/protocol.js";

const config = loadConfig();
const port = Number(process.env.PORT ?? 3000);
const host = "0.0.0.0";
const webRoot = fileURLToPath(new URL("./apps/web", import.meta.url));
const distDir = fileURLToPath(new URL("./apps/web/dist", import.meta.url));
const isProduction =
  process.env.NODE_ENV === "production" &&
  existsSync(join(distDir, "index.html"));

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

const engine = new MemoryEngine(config);
await engine.seed();

let apiHandler:
  | ((req: IncomingMessage, res: ServerResponse) => void)
  | undefined;

const httpServer = createServer((req, res) => {
  const rawUrl = req.url ?? "/";
  const pathname = rawUrl.split("?")[0] ?? "/";
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    req.url = rawUrl.slice(4) || "/";
    apiHandler?.(req, res);
    return;
  }
  if (
    pathname.startsWith("/sms/") ||
    pathname === "/healthz" ||
    pathname === "/readyz" ||
    pathname === "/metrics"
  ) {
    apiHandler?.(req, res);
    return;
  }
  if (vite) {
    vite.middlewares(req, res, () => {
      res.statusCode = 404;
      res.end("Not found");
    });
    return;
  }
  void serveStatic(pathname, res);
});

async function serveStatic(pathname: string, res: ServerResponse) {
  const safePath = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const candidate = join(distDir, safePath === "/" ? "index.html" : safePath);
  const filePath =
    existsSync(candidate) && !candidate.endsWith("/")
      ? candidate
      : join(distDir, "index.html");
  try {
    const content = await readFile(filePath);
    const type = mimeTypes[extname(filePath)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": type });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

const vite = isProduction
  ? null
  : await createViteServer({
      root: webRoot,
      configFile: join(webRoot, "vite.config.ts"),
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });

const app = Fastify({
  logger: { name: "edltp" },
  genReqId: () => randomUUID(),
  logController: new LogController({
    requestIdLogLabel: "correlationId",
    disableRequestLogging: (request) => request.url.startsWith("/sms/r/"),
  }),
  serverFactory: (handler) => {
    apiHandler = handler;
    return httpServer;
  },
});

app.addHook("onSend", async (request, reply) => {
  reply.header("x-correlation-id", request.id);
});
engine.registerRoutes(app);
await app.ready();

const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
interface Feed {
  dispatch(event: WireEvent): void;
}
const feeds = new Set<Feed>();
// Voice-call signaling relay: authenticated sockets by user id.
const callSockets = new Map<string, Set<(message: object) => void>>();
const unsubscribe = engine.onEvent((event) => {
  for (const feed of feeds) feed.dispatch(event);
});

httpServer.on("upgrade", (request, socket, head) => {
  const pathname = (request.url ?? "").split("?")[0];
  if (pathname !== "/ws") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) =>
    wss.emit("connection", ws, request),
  );
});

wss.on("connection", (socket) => {
  engine.setConnections(wss.clients.size);
  let session: { actor: Actor; expiresAt: number } | null = null;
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
    if (socket.readyState === WebSocket.OPEN) {
      heartbeatTimer = setTimeout(
        () => socket.close(4408, "Heartbeat timed out"),
        config.HEARTBEAT_DEGRADED_SECONDS * 1000,
      );
    }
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
    queued += 1;
    inbox = inbox
      .then(async () => {
        if (socket.readyState === WebSocket.OPEN) await run();
      })
      .catch((err: unknown) => {
        app.log.warn({ err }, "WebSocket operation rejected");
        send({ type: "error", code: "INVALID_FRAME" });
      })
      .finally(() => {
        queued -= 1;
      });
  };

  const authorized = (ch: string) =>
    session !== null && engine.canSubscribe(session.actor, ch, unitId);

  const catchUp = (ch: string, after: number, announce: boolean) => {
    if (!authorized(ch) || !session) {
      subscriptions.delete(ch);
      send({ type: "error", code: "FORBIDDEN", ch });
      return;
    }
    const events = engine.readReplay(ch, after, replayLimit + 1);
    const current = events.at(-1)?.seq ?? engine.channelCursor(ch);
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
    for (const item of events) send(audience(item, session.actor));
    subscriptions.set(ch, current);
    if (announce) send({ type: "resume_complete", ch, asOfSeq: current });
  };

  const feed: Feed = {
    dispatch(event) {
      if (!subscriptions.has(event.ch)) return;
      work(async () => {
        const current = subscriptions.get(event.ch);
        if (current === undefined || !session) return;
        if ("seq" in event && event.seq <= current) return;
        if (!authorized(event.ch)) {
          subscriptions.delete(event.ch);
          send({ type: "error", code: "FORBIDDEN", ch: event.ch });
          return;
        }
        if ("seq" in event) {
          if (event.seq > current + 1) {
            catchUp(event.ch, current, true);
            return;
          }
          subscriptions.set(event.ch, event.seq);
        }
        send(audience(event, session.actor));
      });
    },
  };

  feeds.add(feed);
  socket.on("error", (error) =>
    app.log.warn({ err: error }, "WebSocket error"),
  );
  socket.on("close", () => {
    feeds.delete(feed);
    if (session) callSockets.get(session.actor.id)?.delete(send);
    engine.setConnections(wss.clients.size);
    clearTimeout(deadline);
    clearTimeout(heartbeatTimer);
    clearTimeout(leaseTimer);
  });
  socket.on("message", (raw) =>
    work(async () => {
      const frame = gatewayFrame.parse(JSON.parse(raw.toString()));
      if (!session) {
        if (frame.type !== "auth") {
          socket.close(4401, "Authentication required");
          return;
        }
        session = engine.redeemTicket(frame.ticket);
        if (!session) {
          socket.close(4401, "Invalid ticket");
          return;
        }
        clearTimeout(deadline);
        if (session.actor.role === "responder") {
          unitId = engine.getUnitIdForUser(session.actor.id);
          if (unitId) engine.heartbeat(unitId);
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
        const peers = callSockets.get(session.actor.id) ?? new Set();
        peers.add(send);
        callSockets.set(session.actor.id, peers);
        send({ type: "authenticated" });
        return;
      }
      if (frame.type === "ping") {
        if (unitId) engine.heartbeat(unitId);
        alive();
        send({ type: "pong" });
        for (const [ch, cursor] of subscriptions) catchUp(ch, cursor, false);
      } else if (frame.type === "subscribe") {
        for (const ch of frame.channels) {
          if (!subscriptions.has(ch) && subscriptions.size >= 20) {
            send({ type: "error", code: "SUBSCRIPTION_LIMIT" });
            break;
          }
          const resumeFrom = frame.resume[ch] ?? 0;
          subscriptions.set(ch, resumeFrom);
          catchUp(ch, resumeFrom, true);
        }
      } else if (frame.type === "ack") {
        if (frame.seq > (subscriptions.get(frame.ch) ?? -1)) {
          send({ type: "error", code: "INVALID_ACK", ch: frame.ch });
        }
      } else if (frame.type === "call") {
        const targets = engine.callTargets(session.actor, frame);
        if (!targets) {
          send({ type: "error", code: "CALL_FORBIDDEN" });
          return;
        }
        engine.recordCallSignal(
          session.actor,
          frame,
          targets.calleeName,
          targets.userIds.length === 1 ? targets.userIds[0]! : null,
        );
        const relay = {
          type: "call",
          incidentId: frame.incidentId,
          callId: frame.callId,
          from: {
            id: session.actor.id,
            name: session.actor.displayName,
            role: session.actor.role,
          },
          signal: frame.signal,
        };
        let delivered = 0;
        for (const userId of targets.userIds)
          for (const peerSend of callSockets.get(userId) ?? []) {
            peerSend(relay);
            delivered += 1;
          }
        if (!delivered && frame.signal.kind === "invite")
          send({ type: "error", code: "CALL_UNREACHABLE" });
      } else if (frame.type === "loc" && unitId) {
        engine.ingestLocation(unitId, frame);
        alive();
      } else {
        send({ type: "error", code: "FORBIDDEN" });
      }
    }),
  );
});

const recoveryTimer = setInterval(() => engine.tickRecovery(), 250);
const watchdogTimer = setInterval(
  () => engine.tickWatchdog(),
  config.WATCHDOG_INTERVAL_SECONDS * 1000,
);

await new Promise<void>((resolve) => {
  httpServer.listen(port, host, () => resolve());
});
app.log.info({ host, port }, "Rescue Dispatch server listening");

const shutdown = async () => {
  clearInterval(recoveryTimer);
  clearInterval(watchdogTimer);
  unsubscribe();
  for (const client of wss.clients) client.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  if (vite) await vite.close();
  await app.close();
};

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void shutdown().catch((err: unknown) => {
      app.log.error({ err }, "Shutdown failed");
      process.exitCode = 1;
    });
  });
}
